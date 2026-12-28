-- Run once in Supabase SQL Editor after creating the project & bucket:
-- 1) Ensure _prisma_migrations has RLS enabled (if created after initial SQL)
ALTER TABLE IF EXISTS public._prisma_migrations ENABLE ROW LEVEL SECURITY;

-- 2) Auto-enable RLS on any newly created table in public schema (Supabase pattern)
CREATE OR REPLACE FUNCTION public.rls_auto_enable()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table', 'partitioned table')
  LOOP
    IF cmd.schema_name = 'public' THEN
      EXECUTE format('ALTER TABLE IF EXISTS %s ENABLE ROW LEVEL SECURITY', cmd.object_identity);
    END IF;
  END LOOP;
END;
$$;

DROP EVENT TRIGGER IF EXISTS ensure_rls_on_public_tables;
CREATE EVENT TRIGGER ensure_rls_on_public_tables
ON ddl_command_end
WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
EXECUTE FUNCTION public.rls_auto_enable();

-- 3) Storage Bucket ("udyamsaheli-media"): public object URLs enabled via bucket.public = true,
-- while zero storage.objects SELECT/INSERT/UPDATE/DELETE policies prevent anon/authenticated `.list()` enumeration
-- and restrict all writes/deletes exclusively to server-side service_role.
INSERT INTO storage.buckets (id, name, public)
VALUES ('udyamsaheli-media', 'udyamsaheli-media', true)
ON CONFLICT (id) DO UPDATE SET public = true;

-- Service-only quarantine for reversible gallery moderation.
INSERT INTO storage.buckets (id, name, public)
VALUES ('udyamsaheli-quarantine', 'udyamsaheli-quarantine', false)
ON CONFLICT (id) DO UPDATE SET public = false;

DROP POLICY IF EXISTS "Public read udyamsaheli-media" ON storage.objects;
