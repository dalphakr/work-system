-- compat: breaking
-- Earlier servers decode Entity snapshots with a strict YAML definition. Once
-- a reviewed manual link exists, only releases that understand it may boot.
ALTER TABLE work_system_internal.entities ADD CONSTRAINT entities_manual_links_array
  CHECK (NOT (snapshot ? 'manualLinks') OR jsonb_typeof(snapshot->'manualLinks') = 'array');
