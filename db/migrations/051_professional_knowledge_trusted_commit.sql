CREATE SCHEMA professional_knowledge_crypto;
REVOKE ALL ON SCHEMA professional_knowledge_crypto FROM PUBLIC, xiaoshuyin_app;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA professional_knowledge_crypto;

CREATE TABLE app.professional_knowledge_commit_keys (
  key_id text PRIMARY KEY CHECK (key_id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  secret bytea NOT NULL CHECK (octet_length(secret) = 32),
  accept_until timestamptz
);
REVOKE ALL ON TABLE app.professional_knowledge_commit_keys FROM PUBLIC, xiaoshuyin_app;

-- Only the verifier may call the existing atomic writes as a runtime request.
REVOKE EXECUTE ON FUNCTION app.commit_professional_knowledge_review(
  uuid, integer, text, text, text, text, timestamptz, text, text
) FROM xiaoshuyin_app;
REVOKE EXECUTE ON FUNCTION app.commit_professional_knowledge_release(
  uuid, integer, timestamptz, jsonb
) FROM xiaoshuyin_app;

CREATE FUNCTION app.commit_professional_knowledge(p_key_id text, p_payload text, p_mac bytea)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  signing_key bytea;
  crypto_schema name;
  expected_mac bytea;
  difference integer := 0;
  command jsonb;
  target jsonb;
  evidence jsonb;
  effective_time timestamptz;
  authority_clock_offset interval;
  qualification_expires_at timestamptz;
  approval_expires_at timestamptz;
  committed_revision integer;
  issued_at timestamptz;
  db_now timestamptz;
  target_version public.professional_knowledge_versions%ROWTYPE;
  target_knowledge_key text;
BEGIN
  IF session_user <> 'xiaoshuyin_app'
     OR app.professional_review_authorized() IS NOT TRUE
     OR p_key_id IS NULL OR p_key_id !~ '^[a-zA-Z0-9_-]{1,64}$'
     OR p_payload IS NULL OR octet_length(p_payload) > 65536
     OR octet_length(p_mac) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT secret INTO signing_key
    FROM app.professional_knowledge_commit_keys
   WHERE key_id = p_key_id AND (accept_until IS NULL OR accept_until > clock_timestamp())
   FOR SHARE;

  -- pgcrypto can already be installed in an administrator-owned schema.
  SELECT n.nspname INTO crypto_schema
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pgcrypto'
     AND NOT has_schema_privilege('xiaoshuyin_app', n.oid, 'CREATE');

  IF signing_key IS NULL OR crypto_schema IS NULL THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  EXECUTE format('SELECT %I.hmac($1, $2, $3)', crypto_schema)
    INTO expected_mac USING convert_to(p_key_id || ':' || p_payload, 'UTF8'), signing_key, 'sha256'::text;

  -- Compare every byte, irrespective of where a mismatch first occurs.
  FOR byte_index IN 0..31 LOOP
    difference := difference | (get_byte(expected_mac, byte_index) # get_byte(p_mac, byte_index));
  END LOOP;
  IF difference IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_REQUIRED' USING ERRCODE = '42501';
  END IF;

  command := p_payload::jsonb;
  target := command -> 'target';
  evidence := command -> 'evidence';
  issued_at := (command ->> 'issuedAt')::timestamptz;
  db_now := clock_timestamp();
  authority_clock_offset := (command ->> 'authorityClockOffsetMs')::bigint * interval '1 millisecond';

  IF command ->> 'protocol' IS DISTINCT FROM 'xiaoshuyin.professional-knowledge.commit.v1'
     OR (command ->> 'operation' IN (
       'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD', 'PROFESSIONAL_KNOWLEDGE_RELEASE'
     )) IS NOT TRUE
     OR command ->> 'transactionId' IS DISTINCT FROM pg_current_xact_id()::text
     OR command ->> 'accountId' IS DISTINCT FROM public.app_account_id()::text
     OR command ->> 'personId' IS DISTINCT FROM public.app_person_id()::text
     OR command ->> 'assignmentId' IS DISTINCT FROM current_setting('app.professional_review_assignment_id', true)
     OR (command ->> 'requestHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE
     OR (command ->> 'idempotencyKeyHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE
     OR (issued_at <= db_now AND db_now < issued_at + interval '30 seconds') IS NOT TRUE
     OR authority_clock_offset IS NULL THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO target_version
    FROM public.professional_knowledge_versions
   WHERE id = (target ->> 'versionId')::uuid FOR UPDATE;
  IF NOT FOUND OR target_version.revision IS DISTINCT FROM (target ->> 'revision')::integer THEN
    RETURN NULL;
  END IF;
  SELECT knowledge_key INTO target_knowledge_key
    FROM public.professional_knowledge_items WHERE id = target_version.knowledge_id;

  IF target ->> 'knowledgeId' IS DISTINCT FROM target_version.knowledge_id::text
     OR target ->> 'knowledgeKey' IS DISTINCT FROM target_knowledge_key
     OR target ->> 'semanticVersion' IS DISTINCT FROM target_version.semantic_version
     OR target ->> 'contentHash' IS DISTINCT FROM target_version.content_hash
     OR target ->> 'sourceSetHash' IS DISTINCT FROM target_version.source_set_hash
     OR target -> 'scope' IS DISTINCT FROM target_version.scope_metadata
     OR (target ->> 'semanticBindingHash' ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;

  -- Read the wall clock after acquiring the version lock. Any verification
  -- delay since the independent authority check counts against its window.
  db_now := clock_timestamp();
  IF db_now >= issued_at + interval '30 seconds' THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;
  effective_time := db_now + authority_clock_offset;
  qualification_expires_at := (command ->> 'qualificationValidTo')::timestamptz;
  IF ((command ->> 'qualificationValidFrom')::timestamptz <= effective_time) IS NOT TRUE
     OR qualification_expires_at <= effective_time THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_QUALIFICATION_INVALID' USING ERRCODE = '42501';
  END IF;

  CASE command ->> 'operation'
    WHEN 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD' THEN
      IF ((evidence ->> 'reviewedAt')::timestamptz <= effective_time) IS NOT TRUE THEN
        RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
      committed_revision := app.commit_professional_knowledge_review(
        target_version.id, target_version.revision,
        evidence ->> 'reviewerIdentity', evidence ->> 'qualificationRef',
        evidence ->> 'reviewOutcome', evidence ->> 'reviewReasonCode',
        (evidence ->> 'reviewedAt')::timestamptz,
        evidence ->> 'nextReviewState', evidence ->> 'nextValidityState'
      );
    WHEN 'PROFESSIONAL_KNOWLEDGE_RELEASE' THEN
      IF evidence ->> 'semanticBindingHash' IS DISTINCT FROM target ->> 'semanticBindingHash'
         OR evidence -> 'professionalContentPackageRef' IS DISTINCT FROM
              coalesce(target_version.scope_metadata -> 'professionalContentPackageRef', 'null'::jsonb) THEN
        RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
      END IF;
      approval_expires_at := (evidence ->> 'effectiveTo')::timestamptz;
      IF ((evidence ->> 'reviewedAt')::timestamptz <= effective_time) IS NOT TRUE
         OR ((evidence ->> 'effectiveFrom')::timestamptz <= effective_time) IS NOT TRUE
         OR approval_expires_at <= effective_time
         OR approval_expires_at <= (command ->> 'publicationEffectiveFrom')::timestamptz THEN
        RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_APPROVAL_INVALID' USING ERRCODE = '42501';
      END IF;
      committed_revision := app.commit_professional_knowledge_release(
        target_version.id, target_version.revision,
        (command ->> 'publicationEffectiveFrom')::timestamptz, evidence
      );
    ELSE
      RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END CASE;

  -- The existing writer may wait on database constraints. An expired
  -- decision here rolls back its evidence, state change and success audit.
  db_now := clock_timestamp();
  effective_time := db_now + authority_clock_offset;
  IF qualification_expires_at <= effective_time THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_QUALIFICATION_INVALID' USING ERRCODE = '42501';
  END IF;
  IF approval_expires_at <= effective_time THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_COMMIT_APPROVAL_INVALID' USING ERRCODE = '42501';
  END IF;
  IF db_now >= issued_at + interval '30 seconds' THEN
    RAISE EXCEPTION 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_INVALID' USING ERRCODE = '42501';
  END IF;
  RETURN committed_revision;
END
$function$;

REVOKE ALL ON FUNCTION app.commit_professional_knowledge(text, text, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_professional_knowledge(text, text, bytea) TO xiaoshuyin_app;
