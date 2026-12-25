CREATE OR REPLACE FUNCTION fn_sessions_immutable_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DELETE on sessions is not allowed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'active'
     AND NOT (OLD.end_source = 'inferred' AND NEW.end_source = 'reported') THEN
    RAISE EXCEPTION 'session % already ended (end_source=%)', OLD.id, OLD.end_source
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;

ALTER TABLE workstation_profiles DROP COLUMN present;
