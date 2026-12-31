-- compat: breaking
-- Older servers can dispatch queued API jobs without checking the selected
-- connection or cost consent. Historical receipts grant no new permissions.
ALTER TABLE work_system_internal.transcript_posts
  ALTER COLUMN model_scope DROP NOT NULL,
  ALTER COLUMN ai_model_id DROP NOT NULL,
  ALTER COLUMN model_id DROP NOT NULL,
  ADD COLUMN stop_permit_hash text,
  ADD COLUMN selection_key text,
  ADD COLUMN confirmed_cost boolean NOT NULL DEFAULT false,
  -- Expired recordings may fail without ever having selected a model.
  ADD CONSTRAINT transcript_model_binding CHECK (
    (status IN ('selecting', 'failed') AND model_scope IS NULL
      AND ai_model_id IS NULL AND model_id IS NULL AND selection_key IS NULL
      AND NOT confirmed_cost AND NOT allow_private
      AND personal_pending IS NULL AND personal_calls = 0)
    OR (status <> 'selecting' AND model_scope IS NOT NULL
      AND ai_model_id IS NOT NULL AND model_id IS NOT NULL)
  );
