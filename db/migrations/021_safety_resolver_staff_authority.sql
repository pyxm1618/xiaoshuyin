-- ============================================================================
-- AUTH-007 + AUTH-008 — Safety Resolver Staff Authority Foundation
-- Migration: 021_safety_resolver_staff_authority.sql
--
-- Scope (minimum authority infrastructure only):
--   1. `staff_identities` — explicit human Staff identity bound 1:1 to the
--      authoritative Account ↔ Person binding. Family / Guardian roles are not
--      read, derived or mapped here.
--   2. `staff_capability_grants` — explicit, scoped, time-bounded, revocable
--      capability grant. Only SAFETY_RESOLVE is consumed in this Foundation;
--      the other V1 capability names are registered but no workflow is built.
--   3. `staff_case_assignments` — explicit assignment of one Staff identity to
--      one exact (Family, Case). A global capability never authorizes a Case.
--   4. Append-only authority history: no DELETE, terminal revoke only.
--   5. RLS ENABLE + FORCE on all three tables; the runtime role receives NO
--      direct table privilege. The only runtime read path is the
--      SECURITY DEFINER `app.set_staff_case_context(...)` gate.
--   6. `app.set_staff_case_context(...)` establishes the RLS Family context
--      ONLY after the Staff identity, capability grant and exact Case
--      assignment all verify. It also records the approved policy context in
--      the authority reference consumed by the single `authorize()` decision.
--
-- NOT created here:
--   - professional Safety Rule content, risk thresholds, diagnostic criteria,
--     evidence combinations or frequency thresholds;
--   - Staff UI, Admin Console, SSO, IAM platform, CRM, employee directory;
--   - the other six capability workflows;
--   - any second audit subsystem or second Safety current-state store.
--
-- Historical migrations 001–020 are not modified. Forward-only remediation.
-- ============================================================================

-- The composite foreign key below needs a unique key over exactly
-- (persons.id, persons.account_id). `id` is already the primary key and
-- `account_id` is already unique; this constraint makes the 1:1 Account↔Person
-- binding directly referenceable without a second identity table.
ALTER TABLE persons
  ADD CONSTRAINT persons_id_account_id_key UNIQUE (id, account_id);

-- ── Step 01: Staff identity binding ─────────────────────────────────────────

CREATE TABLE staff_identities (
  id                     uuid PRIMARY KEY DEFAULT uuidv7(),
  account_id             uuid NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
  person_id              uuid NOT NULL REFERENCES persons (id) ON DELETE RESTRICT,
  identity_kind          text NOT NULL DEFAULT 'HUMAN_STAFF',
  status                 text NOT NULL DEFAULT 'ACTIVE',
  created_at             timestamptz NOT NULL DEFAULT now(),
  revoked_at             timestamptz,
  revoked_by_person_id   uuid REFERENCES persons (id) ON DELETE RESTRICT,

  -- Account ↔ Person = 1:1. A Staff identity is an explicit human Staff record,
  -- never an inference from family membership, guardian relationship or AI.
  CONSTRAINT staff_identities_account_key UNIQUE (account_id),
  CONSTRAINT staff_identities_person_key  UNIQUE (person_id),
  CONSTRAINT staff_identities_person_account_fk
    FOREIGN KEY (person_id, account_id)
    REFERENCES persons (id, account_id)
    ON DELETE RESTRICT,
  CONSTRAINT staff_identities_identity_kind_check
    CHECK (identity_kind = 'HUMAN_STAFF'),
  CONSTRAINT staff_identities_status_check
    CHECK (status IN ('ACTIVE', 'REVOKED')),
  CONSTRAINT staff_identities_revocation_consistency
    CHECK ((status = 'REVOKED') = (revoked_at IS NOT NULL)),
  CONSTRAINT staff_identities_revoker_consistency
    CHECK ((revoked_at IS NULL) = (revoked_by_person_id IS NULL))
);

-- ── Step 02: explicit capability grants ─────────────────────────────────────

CREATE TABLE staff_capability_grants (
  id                     uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_identity_id      uuid NOT NULL REFERENCES staff_identities (id) ON DELETE RESTRICT,
  capability             text NOT NULL,
  capability_scope       text NOT NULL,
  status                 text NOT NULL DEFAULT 'ACTIVE',
  valid_from             timestamptz NOT NULL DEFAULT now(),
  valid_until            timestamptz,
  granted_by_person_id   uuid NOT NULL REFERENCES persons (id) ON DELETE RESTRICT,
  granted_at             timestamptz NOT NULL DEFAULT now(),
  revoked_by_person_id   uuid REFERENCES persons (id) ON DELETE RESTRICT,
  revoked_at             timestamptz,

  -- Closed V1 capability vocabulary. A granted capability never implies
  -- another capability and there is no ADMIN / universal Staff authority.
  CONSTRAINT staff_capability_grants_capability_check CHECK (
    capability IN (
      'PROFESSIONAL_REVIEW',
      'SAFETY_REVIEW',
      'SAFETY_RESOLVE',
      'DATA_RIGHTS',
      'QUALITY_REVIEW',
      'EXCEPTION_SUPPORT',
      'SERVICE_CONTROL'
    )
  ),
  CONSTRAINT staff_capability_grants_scope_check
    CHECK (length(btrim(capability_scope)) BETWEEN 1 AND 64),
  CONSTRAINT staff_capability_grants_status_check
    CHECK (status IN ('ACTIVE', 'REVOKED')),
  CONSTRAINT staff_capability_grants_validity_check
    CHECK (valid_until IS NULL OR valid_until > valid_from),
  CONSTRAINT staff_capability_grants_revocation_consistency
    CHECK ((status = 'REVOKED') = (revoked_at IS NOT NULL)),
  CONSTRAINT staff_capability_grants_revoker_consistency
    CHECK ((revoked_at IS NULL) = (revoked_by_person_id IS NULL))
);

-- At most one ACTIVE grant for the same identity + capability + scope. A
-- revoked grant is retained as history and a new grant may then be issued.
CREATE UNIQUE INDEX staff_capability_grants_one_active
  ON staff_capability_grants (staff_identity_id, capability, capability_scope)
  WHERE status = 'ACTIVE';

CREATE INDEX staff_capability_grants_identity_idx
  ON staff_capability_grants (staff_identity_id, capability, granted_at DESC);

-- ── Step 03: Case-specific assignments ──────────────────────────────────────

CREATE TABLE staff_case_assignments (
  id                     uuid PRIMARY KEY DEFAULT uuidv7(),
  staff_identity_id      uuid NOT NULL REFERENCES staff_identities (id) ON DELETE RESTRICT,
  family_id              uuid NOT NULL REFERENCES families (id) ON DELETE RESTRICT,
  case_id                uuid NOT NULL,
  status                 text NOT NULL DEFAULT 'ACTIVE',
  valid_from             timestamptz NOT NULL DEFAULT now(),
  valid_until            timestamptz,
  assigned_by_person_id  uuid NOT NULL REFERENCES persons (id) ON DELETE RESTRICT,
  assigned_at            timestamptz NOT NULL DEFAULT now(),
  revoked_by_person_id   uuid REFERENCES persons (id) ON DELETE RESTRICT,
  revoked_at             timestamptz,

  -- Cross-Family assignment is structurally impossible.
  CONSTRAINT staff_case_assignments_case_family_fk
    FOREIGN KEY (case_id, family_id) REFERENCES cases (id, family_id)
    ON DELETE RESTRICT,
  CONSTRAINT staff_case_assignments_status_check
    CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED')),
  CONSTRAINT staff_case_assignments_validity_check
    CHECK (valid_until IS NULL OR valid_until > valid_from),
  CONSTRAINT staff_case_assignments_revocation_consistency
    CHECK ((status = 'ACTIVE') = (revoked_at IS NULL)),
  CONSTRAINT staff_case_assignments_revoker_consistency
    CHECK ((revoked_at IS NULL) = (revoked_by_person_id IS NULL))
);

-- One ACTIVE assignment per identity + exact Case. Revoked / expired rows stay
-- as authority history and do not block a later explicit reassignment.
CREATE UNIQUE INDEX staff_case_assignments_one_active
  ON staff_case_assignments (staff_identity_id, case_id)
  WHERE status = 'ACTIVE';

CREATE INDEX staff_case_assignments_case_idx
  ON staff_case_assignments (case_id, staff_identity_id, assigned_at DESC);

-- ── Step 04: append-only authority history guard ────────────────────────────
-- Grant / revoke / assignment / identity revocation are authority facts, not
-- mutable profile data. Rows are never deleted and terminal rows never reopen.
-- The row itself records who and when, so the authority history is
-- reconstructable without creating a second audit subsystem. Case actions keep
-- using `case_events` + `business_audit_events`.

CREATE FUNCTION app.staff_authority_history_guard() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Production runtime has no DELETE privilege. A deliberate maintenance
    -- cleanup (operator / test fixture) must opt in transaction-locally; this
    -- keeps the normal append-only posture without creating a second audit path.
    IF current_setting('app.staff_authority_maintenance', true) = 'on' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'STAFF_AUTHORITY_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;

  IF TG_TABLE_NAME = 'staff_identities' THEN
    IF NEW.id              IS DISTINCT FROM OLD.id
    OR NEW.account_id      IS DISTINCT FROM OLD.account_id
    OR NEW.person_id       IS DISTINCT FROM OLD.person_id
    OR NEW.identity_kind   IS DISTINCT FROM OLD.identity_kind
    OR NEW.created_at      IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'STAFF_IDENTITY_IS_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'ACTIVE' OR NEW.status <> 'REVOKED' THEN
      RAISE EXCEPTION 'STAFF_IDENTITY_REVOKE_IS_TERMINAL' USING ERRCODE = '23514';
    END IF;

  ELSIF TG_TABLE_NAME = 'staff_capability_grants' THEN
    IF NEW.id                    IS DISTINCT FROM OLD.id
    OR NEW.staff_identity_id     IS DISTINCT FROM OLD.staff_identity_id
    OR NEW.capability            IS DISTINCT FROM OLD.capability
    OR NEW.capability_scope      IS DISTINCT FROM OLD.capability_scope
    OR NEW.valid_from            IS DISTINCT FROM OLD.valid_from
    OR NEW.valid_until           IS DISTINCT FROM OLD.valid_until
    OR NEW.granted_by_person_id  IS DISTINCT FROM OLD.granted_by_person_id
    OR NEW.granted_at            IS DISTINCT FROM OLD.granted_at
    THEN
      RAISE EXCEPTION 'STAFF_CAPABILITY_GRANT_IS_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'ACTIVE' OR NEW.status <> 'REVOKED' THEN
      RAISE EXCEPTION 'STAFF_CAPABILITY_REVOKE_IS_TERMINAL' USING ERRCODE = '23514';
    END IF;

  ELSIF TG_TABLE_NAME = 'staff_case_assignments' THEN
    IF NEW.id                    IS DISTINCT FROM OLD.id
    OR NEW.staff_identity_id     IS DISTINCT FROM OLD.staff_identity_id
    OR NEW.family_id             IS DISTINCT FROM OLD.family_id
    OR NEW.case_id               IS DISTINCT FROM OLD.case_id
    OR NEW.valid_from            IS DISTINCT FROM OLD.valid_from
    OR NEW.valid_until           IS DISTINCT FROM OLD.valid_until
    OR NEW.assigned_by_person_id IS DISTINCT FROM OLD.assigned_by_person_id
    OR NEW.assigned_at           IS DISTINCT FROM OLD.assigned_at
    THEN
      RAISE EXCEPTION 'STAFF_CASE_ASSIGNMENT_IS_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'ACTIVE' OR NEW.status NOT IN ('REVOKED', 'EXPIRED') THEN
      RAISE EXCEPTION 'STAFF_CASE_ASSIGNMENT_TERMINAL_IS_TERMINAL' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION app.staff_authority_history_guard() FROM PUBLIC;

CREATE TRIGGER staff_identities_history_guard
  BEFORE UPDATE OR DELETE ON staff_identities
  FOR EACH ROW EXECUTE FUNCTION app.staff_authority_history_guard();

CREATE TRIGGER staff_capability_grants_history_guard
  BEFORE UPDATE OR DELETE ON staff_capability_grants
  FOR EACH ROW EXECUTE FUNCTION app.staff_authority_history_guard();

CREATE TRIGGER staff_case_assignments_history_guard
  BEFORE UPDATE OR DELETE ON staff_case_assignments
  FOR EACH ROW EXECUTE FUNCTION app.staff_authority_history_guard();

-- ── Step 05: RLS + least-privilege grants ───────────────────────────────────
-- These are platform authority tables, not Family profile tables. The runtime
-- role gets no table privilege at all. The authority read path is the
-- SECURITY DEFINER function in Step 06, which sets the transaction-local
-- `app.staff_authority_internal` flag only after it starts executing. A future
-- operator role must set `app.staff_authority_maintenance` explicitly; the
-- current runtime role cannot reach that path because it has no table grant.

ALTER TABLE staff_identities         ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_identities         FORCE  ROW LEVEL SECURITY;
ALTER TABLE staff_capability_grants  ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_capability_grants  FORCE  ROW LEVEL SECURITY;
ALTER TABLE staff_case_assignments   ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_case_assignments   FORCE  ROW LEVEL SECURITY;

CREATE POLICY staff_identities_authority_read ON staff_identities
  FOR SELECT
  USING (current_setting('app.staff_authority_internal', true) = 'on');

CREATE POLICY staff_identities_maintenance ON staff_identities
  FOR ALL
  USING (current_setting('app.staff_authority_maintenance', true) = 'on')
  WITH CHECK (current_setting('app.staff_authority_maintenance', true) = 'on');

CREATE POLICY staff_capability_grants_authority_read ON staff_capability_grants
  FOR SELECT
  USING (current_setting('app.staff_authority_internal', true) = 'on');

CREATE POLICY staff_capability_grants_maintenance ON staff_capability_grants
  FOR ALL
  USING (current_setting('app.staff_authority_maintenance', true) = 'on')
  WITH CHECK (current_setting('app.staff_authority_maintenance', true) = 'on');

CREATE POLICY staff_case_assignments_authority_read ON staff_case_assignments
  FOR SELECT
  USING (current_setting('app.staff_authority_internal', true) = 'on');

CREATE POLICY staff_case_assignments_maintenance ON staff_case_assignments
  FOR ALL
  USING (current_setting('app.staff_authority_maintenance', true) = 'on')
  WITH CHECK (current_setting('app.staff_authority_maintenance', true) = 'on');

REVOKE ALL ON staff_identities        FROM PUBLIC;
REVOKE ALL ON staff_capability_grants FROM PUBLIC;
REVOKE ALL ON staff_case_assignments  FROM PUBLIC;
-- Deliberately NO grant to xiaoshuyin_app: only the function below can read.

-- ── Step 06: single production authority gate ───────────────────────────────
-- The function verifies the complete minimum Staff authority fact set before
-- it establishes any Family RLS context:
--
--   active human Staff identity bound to this exact Account + Person
--   AND active, time-valid SAFETY_RESOLVE grant with scope SAFETY
--   AND active, time-valid assignment to this exact (Family, Case)
--
-- A capability grant alone never authorizes a Case. An assignment alone never
-- authorizes without the capability. Family manager / guardian / ordinary
-- participant / ordinary Account / AI have no row here and therefore fail.
--
-- `SET search_path` prevents name shadowing in the SECURITY DEFINER body.

CREATE FUNCTION app.set_staff_case_context(
  p_family_id     uuid,
  p_person_id     uuid,
  p_account_id    uuid,
  p_case_id       uuid,
  p_purpose       text,
  p_policy_ref    text,
  p_policy_version text,
  p_rule_ref      text,
  p_rule_version  text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
DECLARE
  v_staff_identity_id      uuid;
  v_capability_grant_id    uuid;
  v_case_assignment_id     uuid;
  v_authority_ref          text;
BEGIN
  IF p_family_id IS NULL
     OR p_person_id IS NULL
     OR p_account_id IS NULL
     OR p_case_id IS NULL
     OR p_purpose IS NULL OR p_purpose <> 'FAMILY_MANAGEMENT'
     OR p_policy_ref IS NULL OR btrim(p_policy_ref) = ''
     OR p_policy_version IS NULL OR btrim(p_policy_version) = ''
     OR p_rule_ref IS NULL OR btrim(p_rule_ref) = ''
     OR p_rule_version IS NULL OR btrim(p_rule_version) = ''
  THEN
    RAISE EXCEPTION 'SAFETY_RESOLUTION_AUTHORITY_DENIED' USING ERRCODE = 'SRA01';
  END IF;

  -- Open the read path for the three Staff authority tables only. The setting
  -- is transaction-local and is closed again before the function returns.
  PERFORM set_config('app.staff_authority_internal', 'on', true);

  -- 1. Explicit human Staff identity, exact Account ↔ Person binding, and an
  --    ACTIVE Account (AUTH-001 Hard Disable remains authoritative).
  SELECT si.id
    INTO v_staff_identity_id
    FROM public.staff_identities si
    JOIN public.persons p
      ON p.id = si.person_id
     AND p.account_id = si.account_id
    JOIN public.accounts a
      ON a.id = si.account_id
   WHERE si.account_id = p_account_id
     AND si.person_id = p_person_id
     AND si.status = 'ACTIVE'
     AND si.identity_kind = 'HUMAN_STAFF'
     AND a.status = 'ACTIVE';

  IF v_staff_identity_id IS NULL THEN
    RAISE EXCEPTION 'SAFETY_RESOLUTION_AUTHORITY_DENIED' USING ERRCODE = 'SRA01';
  END IF;

  -- 2. The exact capability. Scope is SAFETY. No other capability and no
  --    universal Staff/ADMIN flag is consulted.
  SELECT g.id
    INTO v_capability_grant_id
    FROM public.staff_capability_grants g
   WHERE g.staff_identity_id = v_staff_identity_id
     AND g.capability = 'SAFETY_RESOLVE'
     AND g.capability_scope = 'SAFETY'
     AND g.status = 'ACTIVE'
     AND g.valid_from <= now()
     AND (g.valid_until IS NULL OR g.valid_until > now());

  IF v_capability_grant_id IS NULL THEN
    RAISE EXCEPTION 'SAFETY_RESOLUTION_AUTHORITY_DENIED' USING ERRCODE = 'SRA01';
  END IF;

  -- 3. The exact Case assignment. A different Case assignment is invisible to
  --    this predicate. Revoked / expired / inactive rows fail closed.
  SELECT ca.id
    INTO v_case_assignment_id
    FROM public.staff_case_assignments ca
   WHERE ca.staff_identity_id = v_staff_identity_id
     AND ca.family_id = p_family_id
     AND ca.case_id = p_case_id
     AND ca.status = 'ACTIVE'
     AND ca.valid_from <= now()
     AND (ca.valid_until IS NULL OR ca.valid_until > now());

  IF v_case_assignment_id IS NULL THEN
    RAISE EXCEPTION 'SAFETY_RESOLUTION_AUTHORITY_DENIED' USING ERRCODE = 'SRA01';
  END IF;

  -- 4. Only now establish the Family RLS context. This is the one production
  --    entry that lets a non-household Staff reviewer reach the Case.
  PERFORM set_config('app.family_id', p_family_id::text, true);
  PERFORM set_config('app.person_id', p_person_id::text, true);
  PERFORM set_config('app.purpose',   p_purpose,          true);
  PERFORM set_config('app.staff_family_id', p_family_id::text, true);
  PERFORM set_config('app.staff_case_id',   p_case_id::text,   true);

  -- 5. Opaque, structured authority reference. It records exactly which Staff
  --    identity, capability grant, Case assignment and approved policy/rule
  --    context were used. ResolveRisk persists this reference in the existing
  --    risk_events + business_audit_events audit path.
  v_authority_ref := format(
    'staff_identity:%s;capability_grant:%s;case_assignment:%s;policy:%s@%s;rule:%s@%s',
    v_staff_identity_id,
    v_capability_grant_id,
    v_case_assignment_id,
    p_policy_ref,
    p_policy_version,
    p_rule_ref,
    p_rule_version
  );

  PERFORM set_config('app.staff_identity_id',        v_staff_identity_id::text, true);
  PERFORM set_config('app.capability_grant_id',      v_capability_grant_id::text, true);
  PERFORM set_config('app.case_assignment_id',       v_case_assignment_id::text, true);
  PERFORM set_config('app.safety_resolution_authority_ref', v_authority_ref, true);

  PERFORM set_config('app.staff_authority_internal', 'off', true);
  RETURN v_authority_ref;
END $$;

REVOKE ALL ON FUNCTION app.set_staff_case_context(
  uuid, uuid, uuid, uuid, text, text, text, text, text
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.set_staff_case_context(
  uuid, uuid, uuid, uuid, text, text, text, text, text
) TO xiaoshuyin_app;

-- Read-only transaction-local accessor used by the domain authority source.
-- It never queries a Staff table and returns NULL when no context was set.
CREATE FUNCTION app.safety_resolution_authority_ref()
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.safety_resolution_authority_ref', true), '')
$$;

REVOKE ALL ON FUNCTION app.safety_resolution_authority_ref() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.safety_resolution_authority_ref() TO xiaoshuyin_app;

-- ── Step 07: comments ───────────────────────────────────────────────────────

COMMENT ON TABLE staff_identities IS
  'Explicit human Staff identity, 1:1 with the authoritative Account ↔ Person binding. Never inferred from Family/Guardian/participant roles or AI.';

COMMENT ON TABLE staff_capability_grants IS
  'Explicit, scoped, time-bounded, revocable Staff capability grant. Only SAFETY_RESOLVE is consumed by the current authority foundation.';

COMMENT ON TABLE staff_case_assignments IS
  'Explicit Staff assignment to one exact Family + Case. A global capability never authorizes another Case.';

COMMENT ON FUNCTION app.set_staff_case_context(
  uuid, uuid, uuid, uuid, text, text, text, text, text
) IS
  'Single production SAFETY_RESOLVE authority gate: active Staff identity + active SAFETY_RESOLVE grant + exact Case assignment, then establishes the Family RLS context.';