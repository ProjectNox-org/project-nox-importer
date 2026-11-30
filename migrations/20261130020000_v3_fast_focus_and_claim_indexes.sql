-- Fast partial indexes for P1 executable probe and focus/category ready-work lookups
CREATE INDEX IF NOT EXISTS importer_lite_tasks_p1_exec_idx
  ON public.importer_lite_tasks (state, lease_until)
  WHERE priority = 2 AND monitoring = false AND task_type IN ('IMPORT_CHAPTER', 'PUBLISH') AND state IN ('READY', 'RUNNING');

CREATE INDEX IF NOT EXISTS importer_lite_tasks_p1_ready_work_lookup_idx
  ON public.importer_lite_tasks (work_key, work_id, chapter_key)
  WHERE state = 'READY' AND priority = 2 AND monitoring = false AND task_type IN ('IMPORT_CHAPTER', 'PUBLISH');
