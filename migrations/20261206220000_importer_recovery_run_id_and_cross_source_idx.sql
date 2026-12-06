-- Migration: Recovery Run ID Index & Prioritized Cross-Source Recovery Index
DO $outer$
BEGIN
  IF to_regclass('public.importer_lite_tasks') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS importer_lite_tasks_manual_recovery_run_idx
      ON public.importer_lite_tasks ((checkpoint->>'manualRecoveryRunId'))
      WHERE checkpoint ? 'manualRecoveryRunId';

    CREATE INDEX IF NOT EXISTS importer_lite_tasks_cross_source_recovery_ready_idx
      ON public.importer_lite_tasks (priority ASC, next_run_at ASC, id ASC)
      WHERE state = 'READY'
        AND task_type = 'CATALOG'
        AND idempotency_key LIKE 'lite:metadata:cross-source:v7:%';
  END IF;
END
$outer$;
