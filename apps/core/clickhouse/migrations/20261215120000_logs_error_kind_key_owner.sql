-- What kind of failure a run row records (error_kind), and whose key paid for the run
-- (key_owner), so a failure can be routed to whoever can fix it.
--
-- DEFAULT, not a mutation: a part written before this migration evaluates the default on
-- read, so there is no backfill and no rewrite of prod.logs.
--
-- error_kind defaults to 'other' because the spec says history reads that way, and we
-- genuinely do not know what kind of failure an old row was. New rows never rely on the
-- default: the writer always sets the column, and writes '' for a row that is not an error.
--
-- key_owner defaults to '' -- not recorded, as with session_id and prompt_version. Old
-- rows, OTLP-ingested rows (not our key) and refusals made before a key is resolved all
-- honestly have no key owner.
--
-- Both value sets are small and fixed (error_kind: model_retired, model_disabled,
-- no_provider_key, provider_billing, provider_auth, provider_model_gone, rate_limited,
-- provider_error, other; key_owner: genum, org, custom), so LowCardinality is right here.
-- Contrast the placeholders values in 20260908120000, which are unbounded.
--
-- log_id is not touched. It hashes a fixed list of columns that does not include these.
ALTER TABLE {{DB_NAME}}.logs
    ADD COLUMN IF NOT EXISTS error_kind LowCardinality(String) DEFAULT 'other',
    ADD COLUMN IF NOT EXISTS key_owner LowCardinality(String) DEFAULT '';
