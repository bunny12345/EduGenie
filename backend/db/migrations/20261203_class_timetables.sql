CREATE TABLE IF NOT EXISTS public.class_timetables (
  school_id text NOT NULL,
  class_key text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  schedules jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, class_key, period_start, period_end)
);

ALTER TABLE public.class_timetables ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.class_timetables FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.class_timetables TO service_role;
