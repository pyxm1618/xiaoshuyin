CREATE TABLE public.knowledge_embeddings (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  knowledge_version_id uuid NOT NULL REFERENCES public.professional_knowledge_versions(id) ON DELETE RESTRICT,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  source_set_hash text NOT NULL CHECK (source_set_hash ~ '^[0-9a-f]{64}$'),
  chunk_scheme text NOT NULL CHECK (chunk_scheme = 'v1'),
  chunk_pointer text NOT NULL,
  chunk_pointer_hash text NOT NULL CHECK (chunk_pointer_hash ~ '^[0-9a-f]{64}$'),
  chunk_hash text NOT NULL CHECK (chunk_hash ~ '^[0-9a-f]{64}$'),
  embedding_capability text NOT NULL CHECK (embedding_capability = '020'),
  configured_model_id text NOT NULL CHECK (configured_model_id !~ '^[[:space:]]*$'),
  configured_model_revision text NOT NULL CHECK (configured_model_revision !~ '^[[:space:]]*$'),
  config_fingerprint text NOT NULL CHECK (config_fingerprint ~ '^[0-9a-f]{64}$'),
  dense_dimension integer NOT NULL CHECK (dense_dimension > 0),
  embedding_role text NOT NULL CHECK (embedding_role = 'document'),
  embedding vector NOT NULL CHECK (vector_dims(embedding) = dense_dimension),
  provider_model_echo text NOT NULL CHECK (provider_model_echo IN (
    'PROVIDER_MODEL_ECHO_VERIFIED', 'PROVIDER_MODEL_ECHO_NOT_AVAILABLE'
  )),
  observed_response_envelope text NOT NULL CHECK (observed_response_envelope = 'HTTP_OUTPUT_WRAPPED'),
  generation_request_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT knowledge_embeddings_logical_identity_key UNIQUE (
    knowledge_version_id, content_hash, source_set_hash, chunk_scheme,
    chunk_pointer_hash, chunk_hash, config_fingerprint
  )
);

ALTER TABLE public.knowledge_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_embeddings FORCE ROW LEVEL SECURITY;

CREATE POLICY knowledge_embeddings_current_read
  ON public.knowledge_embeddings FOR SELECT TO xiaoshuyin_app
  USING (
    (
      (public.app_current_purpose() = 'PROFESSIONAL_KNOWLEDGE_ADMIN' AND app.professional_review_authorized())
      OR (public.app_current_purpose() = 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION' AND public.app_family_id() IS NOT NULL)
    )
    AND EXISTS (
      SELECT 1 FROM public.professional_knowledge_versions v
      WHERE v.id = knowledge_version_id
        AND v.content_hash = knowledge_embeddings.content_hash
        AND v.source_set_hash = knowledge_embeddings.source_set_hash
        AND v.lifecycle_status = 'PUBLISHED'
        AND v.review_state = 'CURRENT'
        AND v.validity_state = 'VALID'
        AND v.effective_from <= transaction_timestamp()
        AND (v.effective_to IS NULL OR transaction_timestamp() < v.effective_to)
    )
  );

CREATE POLICY knowledge_embeddings_admin_insert
  ON public.knowledge_embeddings FOR INSERT TO xiaoshuyin_app
  WITH CHECK (
    public.app_current_purpose() = 'PROFESSIONAL_KNOWLEDGE_ADMIN'
    AND app.professional_review_authorized()
    AND EXISTS (
      SELECT 1 FROM public.professional_knowledge_versions v
      WHERE v.id = knowledge_version_id
        AND v.content_hash = knowledge_embeddings.content_hash
        AND v.source_set_hash = knowledge_embeddings.source_set_hash
        AND v.lifecycle_status = 'PUBLISHED'
        AND v.review_state = 'CURRENT'
        AND v.validity_state = 'VALID'
        AND v.effective_from <= transaction_timestamp()
        AND (v.effective_to IS NULL OR transaction_timestamp() < v.effective_to)
    )
  );

REVOKE ALL ON public.knowledge_embeddings FROM PUBLIC, xiaoshuyin_app;
GRANT SELECT, INSERT ON public.knowledge_embeddings TO xiaoshuyin_app;
