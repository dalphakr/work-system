-- compat: additive
-- A push subscription lives no longer than the login which registered it.
CREATE TABLE work_system_internal.ws_push_device (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL CONSTRAINT ws_push_device_session_id_unique UNIQUE
    CONSTRAINT ws_push_device_session_id_ws_session_id_fk REFERENCES work_system_internal.ws_session(id) ON DELETE CASCADE,
  member_id text NOT NULL,
  platform text NOT NULL,
  environment text NOT NULL,
  binding uuid NOT NULL,
  token_hash text NOT NULL,
  sealed_token text NOT NULL,
  preferences jsonb NOT NULL,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ws_push_device_platform CHECK (platform IN ('iphone','ipad','android')),
  CONSTRAINT ws_push_device_environment CHECK (environment = 'production' OR (platform <> 'android' AND environment = 'sandbox'))
);
CREATE INDEX ws_push_device_member ON work_system_internal.ws_push_device (member_id);
CREATE UNIQUE INDEX ws_push_device_destination ON work_system_internal.ws_push_device (platform, environment, token_hash);

CREATE TABLE work_system_internal.ws_push_delivery (
  device_id uuid NOT NULL CONSTRAINT ws_push_delivery_device_id_ws_push_device_id_fk
    REFERENCES work_system_internal.ws_push_device(id) ON DELETE CASCADE,
  notice_id text NOT NULL CONSTRAINT ws_push_delivery_notice_id_conversation_notifications_id_fk
    REFERENCES work_system_internal.conversation_notifications(id) ON DELETE CASCADE,
  preferences jsonb NOT NULL,
  banner text NOT NULL,
  muted boolean NOT NULL,
  enqueued_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  lease uuid,
  CONSTRAINT ws_push_delivery_pk PRIMARY KEY (device_id, notice_id)
);
CREATE INDEX ws_push_delivery_due ON work_system_internal.ws_push_delivery (due_at);
CREATE INDEX ws_push_delivery_notice ON work_system_internal.ws_push_delivery (notice_id);

-- Enqueue in the inbox transaction. A superseded notice (NT-03) disappears by
-- cascade. A change to the read flag alone must never send another alert.
CREATE FUNCTION work_system_internal.enqueue_mobile_push() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, work_system_internal AS $$
BEGIN
  -- Capture settings only. A retry may become more restrictive, never less.
  INSERT INTO work_system_internal.ws_push_delivery(device_id, notice_id, preferences, banner, muted)
  SELECT d.id, NEW.id, d.preferences, coalesce(p.banner, 'all'),
         coalesce(m.notification_level = 'muted', false)
    FROM work_system_internal.ws_push_device d
    JOIN work_system_internal.ws_session s ON s.id = d.session_id AND s.user_id = d.member_id
    JOIN work_system_internal.threads t ON t.id = NEW.thread_id
    LEFT JOIN work_system_internal.conversation_preferences p ON p.user_id = d.member_id
    LEFT JOIN work_system_internal.channel_members m ON m.user_id = d.member_id AND m.channel_id = t.channel_id
   WHERE d.member_id = NEW.user_id AND s.expires_at > now()
     AND (NEW.type <> 'agent_run' OR d.platform = 'ipad')
   ORDER BY d.id FOR KEY SHARE OF d
  ON CONFLICT (device_id, notice_id) DO UPDATE
    SET enqueued_at = now(), due_at = now(), attempts = 0, lease = NULL,
        preferences = EXCLUDED.preferences, banner = EXCLUDED.banner, muted = EXCLUDED.muted;
  IF FOUND THEN
    PERFORM pg_notify('ws_mobile_push', '');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ws_mobile_push
AFTER INSERT OR UPDATE OF created_at ON work_system_internal.conversation_notifications
FOR EACH ROW WHEN (NOT NEW.read AND NEW.type NOT IN ('reaction','share'))
EXECUTE FUNCTION work_system_internal.enqueue_mobile_push();
