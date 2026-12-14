-- compat: additive
ALTER TABLE "work_system_internal"."project_pull_summaries" ADD COLUMN "data_version" integer DEFAULT 0 NOT NULL;
