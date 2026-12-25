-- D-041: whether the workstation still reports the account.
ALTER TABLE workstation_profiles ADD COLUMN present BOOLEAN NOT NULL DEFAULT true;

-- D-041: after a power cut the workstation reports a reconstructed end; it too replaces an inferred one, once.
CREATE OR REPLACE FUNCTION fn_sessions_immutable_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DELETE on sessions is not allowed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'active'
     AND NOT (OLD.end_source = 'inferred' AND NEW.end_source IN ('reported', 'reconstructed')) THEN
    RAISE EXCEPTION 'session % already ended (end_source=%)', OLD.id, OLD.end_source
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
