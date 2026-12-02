-- Capture only forward W1 creations. Historical and legacy rows have no mark.
-- The existing Case INSERT grant applies, while column-level UPDATE grants
-- leave creation_mode immutable to xiaoshuyin_app.
ALTER TABLE cases
  ADD COLUMN creation_mode text
  CONSTRAINT cases_creation_mode_check CHECK (creation_mode = 'START_PRIMARY');
