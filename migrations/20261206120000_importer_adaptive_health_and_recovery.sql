-- Project Nox Importer — Adaptive Source Health, Learned Limits & Self-Healing Recovery Runs (Onda 5)
BEGIN;

-- 1) Expand importer_lite_source_health check & add persistent adaptive operational columns
ALTER TABLE public.importer_lite_source_health
  DROP CONSTRAINT IF EXISTS importer_lite_source_health_health_check;

ALTER TABLE public.importer_lite_source_health
  ADD CONSTRAINT importer_lite_source_health_health_check
  CHECK (health = ANY (ARRAY['HEALTHY'::text, 'DEGRADED'::text, 'RATE_LIMITED'::text, 'RECOVERING'::text, 'BROKEN'::text, 'DISABLED'::text]));

ALTER TABLE public.importer_lite_source_health
  ADD COLUMN IF NOT EXISTS adaptive_rps numeric(6,3),
  ADD COLUMN IF NOT EXISTS adaptive_concurrency integer,
  ADD COLUMN IF NOT EXISTS min_interval_ms integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS batch_size_factor numeric(4,2) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS recovery_stage text NOT NULL DEFAULT 'STEADY',
  ADD COLUMN IF NOT EXISTS recovery_success_streak integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS degradation_count_24h integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_degraded_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_recovered_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_ramp_at timestamptz,
  ADD COLUMN IF NOT EXISTS learned_safe_rps numeric(6,3),
  ADD COLUMN IF NOT EXISTS learned_safe_concurrency integer,
  ADD COLUMN IF NOT EXISTS paused_task_types text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS success_count_window integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS failure_count_window integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ewma_latency_ms integer,
  ADD COLUMN IF NOT EXISTS failure_patterns jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS next_probe_at timestamptz;

ALTER TABLE public.importer_lite_source_health
  DROP CONSTRAINT IF EXISTS importer_lite_source_health_recovery_stage_check;

ALTER TABLE public.importer_lite_source_health
  ADD CONSTRAINT importer_lite_source_health_recovery_stage_check
  CHECK (recovery_stage = ANY (ARRAY['STEADY'::text, 'COOLING'::text, 'PROBING'::text, 'RAMP_1'::text, 'RAMP_2'::text]));

-- 2) Persistent idempotent one-click / scheduled recovery run ledger
CREATE TABLE IF NOT EXISTS public.importer_recovery_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger_type text NOT NULL,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  requested_by uuid,
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status = ANY (ARRAY['PENDING'::text, 'RUNNING'::text, 'DISPATCHED'::text, 'COMPLETED'::text, 'FAILED'::text])),
  analyzed_count integer NOT NULL DEFAULT 0,
  eligible_count integer NOT NULL DEFAULT 0,
  dispatched_count integer NOT NULL DEFAULT 0,
  closed_resolved_count integer NOT NULL DEFAULT 0,
  orphans_requeued_count integer NOT NULL DEFAULT 0,
  cross_source_queued_count integer NOT NULL DEFAULT 0,
  human_review_count integer NOT NULL DEFAULT 0,
  external_blocked_count integer NOT NULL DEFAULT 0,
  completed_recovered_count integer NOT NULL DEFAULT 0,
  tracked_task_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  dispatched_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Guarantee at most one active global manual recovery execution at a time
CREATE UNIQUE INDEX IF NOT EXISTS importer_recovery_runs_active_global_idx
  ON public.importer_recovery_runs (trigger_type)
  WHERE trigger_type = 'MANUAL_GLOBAL' AND status = ANY (ARRAY['PENDING'::text, 'RUNNING'::text]);

CREATE INDEX IF NOT EXISTS importer_recovery_runs_created_idx
  ON public.importer_recovery_runs (created_at DESC);

CREATE INDEX IF NOT EXISTS importer_recovery_runs_status_created_idx
  ON public.importer_recovery_runs (status, created_at DESC);

-- 3) Efficient recovery query index on blocked/retry_wait tasks by state, task_type, work_id
CREATE INDEX IF NOT EXISTS importer_lite_tasks_recovery_state_type_work_idx
  ON public.importer_lite_tasks (state, task_type, work_id, updated_at)
  WHERE state = ANY (ARRAY['BLOCKED'::text, 'RETRY_WAIT'::text]);

-- 4) Role grants matching existing PG18 + local/Supabase roles
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nox_importer') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.importer_recovery_runs TO nox_importer;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nox_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.importer_recovery_runs TO nox_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nox_readonly') THEN
    GRANT SELECT ON public.importer_recovery_runs TO nox_readonly;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nox_worker') THEN
    GRANT SELECT ON public.importer_recovery_runs TO nox_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON public.importer_recovery_runs TO service_role;
  END IF;
END
$$;

COMMIT;
