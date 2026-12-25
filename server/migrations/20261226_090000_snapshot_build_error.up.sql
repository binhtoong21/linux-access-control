-- D-039: why the last snapshot build of a workstation failed; NULL = it succeeded.
ALTER TABLE sync_states ADD COLUMN build_error TEXT DEFAULT NULL;
