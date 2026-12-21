-- Current state and immutable history for one workspace per schema.
CREATE DOMAIN config_identifier AS text COLLATE "C"
  CHECK (VALUE ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$');

CREATE TABLE config_tenant (
  id config_identifier PRIMARY KEY,
  name text NOT NULL CHECK (length(name) <= 100 AND btrim(name) <> ''),
  parent_id config_identifier,
  depth integer NOT NULL CHECK (depth >= 0),
  parent_depth integer GENERATED ALWAYS AS (depth - 1) STORED,
  ordinal integer NOT NULL UNIQUE CHECK (ordinal >= 0),
  CHECK ((parent_id IS NULL) = (depth = 0)),
  UNIQUE (id, depth),
  -- Each edge strictly decreases depth. Even a multi-row write cannot form a cycle.
  FOREIGN KEY (parent_id, parent_depth) REFERENCES config_tenant (id, depth)
);

CREATE UNIQUE INDEX config_one_root ON config_tenant (depth) WHERE depth = 0;
CREATE INDEX config_children ON config_tenant (parent_id);

-- Numbers enter the system as finite JavaScript numbers. Use numeric for exact
-- comparisons with the decimal scalar stored in JSONB.
CREATE DOMAIN config_bound AS numeric
  CHECK (VALUE BETWEEN -1.7976931348623157e308 AND 1.7976931348623157e308);

CREATE FUNCTION config_value_valid(val jsonb, kind text, lo numeric, hi numeric)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  -- Keep the numeric cast in its own statement so the planner cannot fold
  -- a string or boolean constant into a cast before checking its kind.
  IF jsonb_typeof(val) IS DISTINCT FROM kind THEN RETURN false; END IF;
  IF kind = 'number' THEN
    RETURN (val::numeric BETWEEN -1.7976931348623157e308 AND 1.7976931348623157e308)
       AND (lo IS NULL OR val::numeric >= lo)
       AND (hi IS NULL OR val::numeric <= hi);
  END IF;
  IF kind = 'string' THEN RETURN length(val #>> '{}') <= 4000; END IF;
  RETURN kind = 'boolean';
END
$$;

CREATE TABLE config_definition (
  key config_identifier PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('boolean', 'number', 'string')),
  description text NOT NULL CHECK (length(description) <= 500),
  default_value jsonb NOT NULL,
  minimum config_bound,
  maximum config_bound,
  ordinal integer NOT NULL UNIQUE CHECK (ordinal >= 0),
  CHECK (kind = 'number' OR (minimum IS NULL AND maximum IS NULL)),
  CHECK (minimum <= maximum),
  CHECK (config_value_valid(default_value, kind, minimum, maximum))
);

CREATE TABLE config_override (
  tenant_id config_identifier NOT NULL REFERENCES config_tenant (id),
  key config_identifier NOT NULL REFERENCES config_definition (key),
  value jsonb NOT NULL,
  ordinal bigint NOT NULL UNIQUE CHECK (ordinal >= 0),
  PRIMARY KEY (tenant_id, key)
);
CREATE INDEX config_override_definition ON config_override (key);

CREATE FUNCTION config_check_override() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  valid boolean;
BEGIN
  SELECT config_value_valid(NEW.value, kind, minimum, maximum)
    INTO valid FROM config_definition WHERE key = NEW.key FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing definition' USING ERRCODE = '23503';
  ELSIF NOT valid THEN
    RAISE EXCEPTION 'Override violates definition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER config_validate_override BEFORE INSERT OR UPDATE OF value, key
  ON config_override FOR EACH ROW EXECUTE FUNCTION config_check_override();

CREATE TABLE config_history (
  version bigint PRIMARY KEY CHECK (version BETWEEN 1 AND 9007199254740991),
  parent_version bigint REFERENCES config_history (version),
  author text NOT NULL CHECK (btrim(author) <> ''),
  reason text NOT NULL CHECK (length(reason) <= 300 AND btrim(reason) <> ''),
  created_at timestamptz NOT NULL CHECK (isfinite(created_at)),
  snapshot jsonb NOT NULL,
  CHECK (parent_version IS NOT DISTINCT FROM NULLIF(version - 1, 0)),
  CHECK ((snapshot -> 'version' = to_jsonb(version)
     AND jsonb_typeof(snapshot -> 'tenants') = 'array'
     AND jsonb_typeof(snapshot -> 'definitions') = 'array'
     AND jsonb_typeof(snapshot -> 'overrides') = 'array') IS TRUE)
);

CREATE TABLE config_head (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  version bigint NOT NULL REFERENCES config_history (version),
  root_id config_identifier NOT NULL,
  root_depth integer GENERATED ALWAYS AS (0) STORED,
  -- Require an actual root at commit, allowing replacement inside a restore.
  FOREIGN KEY (root_id, root_depth) REFERENCES config_tenant (id, depth)
    DEFERRABLE INITIALLY DEFERRED
);

CREATE FUNCTION config_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Unsupported % on %', TG_OP, TG_TABLE_NAME USING ERRCODE = '23514';
END
$$;

-- Definitions are created or removed as units. In-place constraint changes
-- could silently invalidate previously checked overrides.
CREATE TRIGGER config_definition_immutable BEFORE UPDATE ON config_definition
  FOR EACH STATEMENT EXECUTE FUNCTION config_reject_mutation();
CREATE TRIGGER config_history_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON config_history
  FOR EACH STATEMENT EXECUTE FUNCTION config_reject_mutation();
CREATE TRIGGER config_keep_head BEFORE DELETE OR TRUNCATE ON config_head
  FOR EACH STATEMENT EXECUTE FUNCTION config_reject_mutation();
CREATE TRIGGER config_next_head BEFORE UPDATE ON config_head
  FOR EACH ROW WHEN (NEW.version <> OLD.version + 1)
  EXECUTE FUNCTION config_reject_mutation();
