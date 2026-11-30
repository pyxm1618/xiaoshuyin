-- V1 Technical Design §29.6: dependency invalidation changes review state
-- independently of a Goal's original confirmation and lifecycle.
-- The existing update guard still controls who may change either state.
ALTER TABLE public.goals
  DROP CONSTRAINT goals_confirmation_state_check,
  ADD CONSTRAINT goals_confirmation_state_check CHECK (
    CASE confirmation_state
      WHEN 'UNCONFIRMED' THEN confirmed_by_person_id IS NULL AND confirmed_at IS NULL
      WHEN 'CONFIRMED' THEN
        lifecycle_status = 'ACTIVE'
        AND confirmed_by_person_id IS NOT NULL
        AND confirmed_at IS NOT NULL
      ELSE false
    END
  );
