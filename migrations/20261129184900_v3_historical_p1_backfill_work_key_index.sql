-- Create partial index matching pendingGraduation / historicalP1Backfill work_key anti-join
CREATE INDEX CONCURRENTLY IF NOT EXISTS importer_lite_tasks_hist_p1_work_key_idx
  ON public.importer_lite_tasks (work_key)
  WHERE task_type = 'CATALOG'
    AND monitoring = false
    AND base_priority = 2
    AND state IN ('READY', 'RUNNING', 'RETRY_WAIT')
    AND payload ? 'historicalP1Backfill';
