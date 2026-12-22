-- The legacy author text remains untouched. Only new audit rows attest an actor.
CREATE TABLE config_identity (
  id uuid PRIMARY KEY,
  login text UNIQUE CHECK (login ~ '^[a-z0-9][a-z0-9_.-]{0,63}$'),
  display text NOT NULL CHECK (length(display) BETWEEN 1 AND 100),
  password text,
  disabled boolean NOT NULL,
  CHECK ((login IS NULL) = (password IS NULL))
);
CREATE TABLE config_organization (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100)
);
-- A retired binding remains as evidence. Textual tenant IDs can be reused.
CREATE TABLE config_binding (
  id uuid PRIMARY KEY,
  tenant_id config_identifier NOT NULL,
  org_id uuid REFERENCES config_organization,
  born bigint NOT NULL REFERENCES config_history,
  retired boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX config_active_binding ON config_binding(tenant_id) WHERE NOT retired;
CREATE UNIQUE INDEX config_platform_binding ON config_binding((true)) WHERE NOT retired AND org_id IS NULL;
CREATE TABLE config_grant (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES config_identity,
  role text NOT NULL CHECK(role IN ('PLATFORM_ADMIN','TENANT_EDITOR','TENANT_VIEWER','SDK_CLIENT')),
  retired boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX config_active_grant ON config_grant(user_id) WHERE NOT retired;
CREATE TABLE config_scope (
  grant_id uuid NOT NULL REFERENCES config_grant,
  binding_id uuid NOT NULL REFERENCES config_binding,
  PRIMARY KEY(grant_id,binding_id)
);
CREATE TABLE config_scope_revision (
  grant_id uuid NOT NULL REFERENCES config_grant,
  local_version bigint NOT NULL CHECK(local_version > 0),
  revision bigint NOT NULL REFERENCES config_history,
  PRIMARY KEY(grant_id,local_version),
  UNIQUE(grant_id,revision)
);
CREATE TABLE config_credential (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES config_identity,
  kind text NOT NULL CHECK(kind IN ('session','sdk')),
  digest text UNIQUE NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  label text NOT NULL CHECK(length(label) BETWEEN 1 AND 100),
  created timestamptz NOT NULL,
  expires timestamptz NOT NULL CHECK(isfinite(expires) AND expires > created),
  revoked boolean NOT NULL DEFAULT false
);
CREATE INDEX config_active_credentials ON config_credential(user_id) WHERE NOT revoked;
CREATE TABLE config_audit (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor uuid NOT NULL REFERENCES config_identity,
  type text NOT NULL CHECK(type IN ('USER','PLATFORM_ADMIN','TENANT_EDITOR','TENANT_VIEWER','SDK_CLIENT')),
  display text NOT NULL,
  action text NOT NULL,
  resource text NOT NULL,
  timestamp timestamptz NOT NULL DEFAULT now(),
  revision bigint UNIQUE REFERENCES config_history,
  reason text,
  CHECK ((revision IS NULL) = (reason IS NULL))
);
CREATE TRIGGER config_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON config_audit
  FOR EACH STATEMENT EXECUTE FUNCTION config_reject_mutation();
CREATE TRIGGER config_mapping_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON config_scope_revision
  FOR EACH STATEMENT EXECUTE FUNCTION config_reject_mutation();

-- After provisioning, an older server cannot silently append unaudited history.
CREATE FUNCTION config_require_actor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM config_identity) AND NOT EXISTS (
    SELECT FROM config_audit a WHERE a.revision=NEW.version AND a.display=NEW.author
      AND a.reason=NEW.reason AND a.action IN ('publish','rollback')
  ) THEN
    RAISE EXCEPTION 'Configuration publication requires an audit event' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE CONSTRAINT TRIGGER config_publication_audited AFTER INSERT ON config_history
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION config_require_actor();
