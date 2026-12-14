-- compat: additive

CREATE TABLE "ws_credential" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"password" text,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"scope" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "ws_agent_action_call" (
	"run_id" uuid NOT NULL,
	"call_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"command" text NOT NULL,
	"input_hash" text NOT NULL,
	"input" jsonb NOT NULL,
	"effect" jsonb NOT NULL,
	"requires_approval" boolean NOT NULL,
	"decision" text,
	"scope" text,
	"approval_basis" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"dispatch_id" uuid,
	"applied_at" timestamp with time zone,
	"result" jsonb,
	CONSTRAINT "ws_agent_action_call_run_id_call_id_pk" PRIMARY KEY("run_id","call_id")
);
CREATE TABLE "ws_agent_action_confirmation" (
	"run_id" uuid NOT NULL,
	"token_id" text NOT NULL,
	"call_id" text,
	"command" text NOT NULL,
	"input_hash" text NOT NULL,
	"effect" jsonb NOT NULL,
	"reason" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ws_agent_action_confirmation_run_id_token_id_pk" PRIMARY KEY("run_id","token_id")
);
CREATE TABLE "ws_agent_run_item" (
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"cursor" integer NOT NULL,
	"patch_chars" integer DEFAULT 0 NOT NULL,
	"request_id" text,
	"entry" jsonb NOT NULL,
	"resolution" jsonb,
	CONSTRAINT "ws_agent_run_item_run_id_seq_pk" PRIMARY KEY("run_id","seq"),
	CONSTRAINT "ws_agent_run_item_run_id_request_id_unique" UNIQUE("run_id","request_id")
);
CREATE TABLE "ws_agent_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"project_id" text,
	"parent_thread_id" text,
	"retired" boolean DEFAULT false NOT NULL,
	"retry_of" uuid,
	"retry_digest" text,
	"answer_id" text NOT NULL,
	"device_hash" text NOT NULL,
	"device_name" text NOT NULL,
	"prompt_settings" jsonb,
	"settings_revision" integer,
	"harness" text NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"update_seq" integer DEFAULT 0 NOT NULL,
	"last_seq" integer DEFAULT 0 NOT NULL,
	"cursor" integer DEFAULT 0 NOT NULL,
	"usage" jsonb,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"error" text,
	"logs_public" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ws_agent_run_retry_of_unique" UNIQUE("retry_of")
);
CREATE TABLE "thread_attachment_parts" (
	"attachment_id" text NOT NULL,
	"byte_offset" integer NOT NULL,
	"data" text NOT NULL,
	CONSTRAINT "thread_attachment_parts_attachment_id_byte_offset_pk" PRIMARY KEY("attachment_id","byte_offset")
);
CREATE TABLE "thread_attachment_refs" (
	"attachment_id" text NOT NULL,
	"post_id" text NOT NULL,
	CONSTRAINT "thread_attachment_refs_attachment_id_post_id_pk" PRIMARY KEY("attachment_id","post_id")
);
CREATE TABLE "thread_attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"uploader_id" text NOT NULL,
	"thread_id" text,
	"agent_thread_id" text,
	"name" text NOT NULL,
	"size" integer NOT NULL,
	"received" integer DEFAULT 0 NOT NULL,
	"preview" text,
	"ready" boolean DEFAULT false NOT NULL,
	"agent_only" boolean DEFAULT false NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "ws_avatar" (
	"member_id" text PRIMARY KEY NOT NULL,
	"data" text NOT NULL
);
CREATE TABLE "ws_channel_context" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"summary" text NOT NULL,
	"covered_sequence" integer DEFAULT 0 NOT NULL,
	"covered_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_by" text,
	"source_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text NOT NULL
);
CREATE TABLE "channel_event_replies" (
	"reply_id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"counted" boolean DEFAULT false NOT NULL
);
CREATE TABLE "channel_events" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"source_channel_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"type" text NOT NULL,
	"actor_member_id" text,
	"actor_agent" text,
	"reply_count" integer,
	"created_at" timestamp(3) with time zone NOT NULL
);
CREATE TABLE "channel_members" (
	"channel_id" text NOT NULL,
	"user_id" text NOT NULL,
	"last_read_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"sub_channel_display" text DEFAULT 'events' NOT NULL,
	"notification_level" text DEFAULT 'mentions' NOT NULL,
	"is_open" boolean DEFAULT true NOT NULL,
	"history_visible_from" timestamp(3) with time zone,
	CONSTRAINT "channel_members_channel_id_user_id_pk" PRIMARY KEY("channel_id","user_id")
);
CREATE TABLE "channels" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"project_id" text,
	"folder_path" text DEFAULT '' NOT NULL,
	"creator_id" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_main" boolean DEFAULT false NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"direct_key" text,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "conversation_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"send_key" text DEFAULT 'enter' NOT NULL,
	"banner" text DEFAULT 'all' NOT NULL
);
CREATE TABLE "project_deferred_github_pulls" (
	"project_id" text NOT NULL,
	"number" integer NOT NULL,
	CONSTRAINT "project_deferred_github_pulls_project_id_number_pk" PRIMARY KEY("project_id","number")
);
CREATE TABLE "ws_agent_session" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
CREATE TABLE "ws_plugin_device_catalog" (
	"release_id" uuid NOT NULL,
	"member_id" text NOT NULL,
	"device_id" text NOT NULL,
	"tools" jsonb NOT NULL,
	CONSTRAINT "ws_plugin_device_catalog_release_id_member_id_device_id_pk" PRIMARY KEY("release_id","member_id","device_id")
);
CREATE TABLE "ws_event" (
	"workspace_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"audience" jsonb NOT NULL
);
CREATE TABLE "file_channels" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"path" text NOT NULL,
	CONSTRAINT "file_channels_project_id_path_unique" UNIQUE("project_id","path")
);
CREATE TABLE "file_comment_anchors" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"anchor" jsonb NOT NULL
);
CREATE TABLE "file_thread_activity" (
	"thread_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"posted_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "file_thread_activity_thread_id_channel_id_pk" PRIMARY KEY("thread_id","channel_id")
);
CREATE TABLE "project_github_accounts" (
	"workspace_id" text NOT NULL,
	"member_id" text NOT NULL,
	"github_id" text NOT NULL,
	"login" text NOT NULL,
	"avatar_src" text,
	"refresh_expires_at" timestamp with time zone,
	"token" text NOT NULL,
	"refresh_token" text,
	"expires_at" timestamp with time zone,
	CONSTRAINT "project_github_accounts_workspace_id_member_id_pk" PRIMARY KEY("workspace_id","member_id"),
	CONSTRAINT "project_github_accounts_workspace_id_github_id_unique" UNIQUE("workspace_id","github_id")
);
CREATE TABLE "project_github_apps" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text NOT NULL,
	"private_key" text NOT NULL,
	"organization" text NOT NULL,
	"installation_id" text NOT NULL,
	"callback" text NOT NULL
);
CREATE TABLE "project_github_challenges" (
	"state" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"member_id" text NOT NULL,
	"callback" text,
	"verifier" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
CREATE TABLE "project_github_discussion_posts" (
	"pull_id" text NOT NULL,
	"kind" text NOT NULL,
	"github_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"parent_thread_id" text NOT NULL,
	"remote_parent_id" text,
	"github_author_id" text NOT NULL,
	"member_id" text,
	"remote_digest" text NOT NULL,
	"remote_updated_at" timestamp with time zone NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	CONSTRAINT "project_github_discussion_posts_pull_id_kind_github_id_pk" PRIMARY KEY("pull_id","kind","github_id"),
	CONSTRAINT "project_github_discussion_posts_thread_id_unique" UNIQUE("thread_id")
);
CREATE TABLE "project_github_registrations" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"organization" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"app_id" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text NOT NULL,
	"private_key" text NOT NULL,
	"callback" text NOT NULL,
	"pending_webhook_key" text
);
CREATE TABLE "project_github_returns" (
	"state" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"member_id" text NOT NULL,
	"code" text,
	"installation_id" text,
	"error" text,
	"expires_at" timestamp with time zone NOT NULL
);
CREATE TABLE "project_github_setups" (
	"state" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"member_id" text NOT NULL,
	"organization" text NOT NULL,
	"callback" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"app_id" text,
	"slug" text,
	"client_id" text,
	"client_secret" text,
	"private_key" text
);
CREATE TABLE "project_github_webhook_deliveries" (
	"workspace_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"delivery_id" uuid NOT NULL,
	CONSTRAINT "project_github_webhook_deliveries_workspace_id_installation_id_delivery_id_pk" PRIMARY KEY("workspace_id","installation_id","delivery_id")
);
CREATE TABLE "project_github_webhook_keys" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"ciphertext" text NOT NULL
);
CREATE TABLE "project_github_webhook_state" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"installation_id" text NOT NULL,
	"hook_url" text NOT NULL,
	"verified" boolean NOT NULL
);
CREATE TABLE "ws_harness_session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ai_thread_id" text NOT NULL,
	"device_id" text NOT NULL,
	"session_ref" uuid NOT NULL,
	"device_name" text NOT NULL,
	"ended" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ws_harness_session_ai_thread_id_session_ref_unique" UNIQUE("ai_thread_id","session_ref")
);
CREATE TABLE "project_inline_comments" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"review_id" text NOT NULL,
	"path" text NOT NULL,
	"line" integer NOT NULL,
	"side" text NOT NULL,
	"head_sha" text NOT NULL,
	"hunk" text NOT NULL,
	"github_comment_id" text,
	"github_node_id" text
);
CREATE TABLE "ws_invitation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"request_id" uuid,
	"request_origin" text,
	"email_delivery" text,
	"email_attempted_at" timestamp with time zone,
	"creator_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "project_issue_completion_merges" (
	"pull_id" text PRIMARY KEY NOT NULL,
	"issue_id" text NOT NULL,
	"member_id" text NOT NULL,
	"request_id" text NOT NULL,
	"head_sha" text NOT NULL
);
CREATE TABLE "project_issue_completion_receipts" (
	"request_id" text PRIMARY KEY NOT NULL,
	"issue_id" text NOT NULL,
	"member_id" text NOT NULL,
	"input_hash" text NOT NULL,
	"result" jsonb NOT NULL
);
CREATE TABLE "project_issue_generation_jobs" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"fields" text[] NOT NULL,
	"prompt" text NOT NULL,
	"source_thread_ids" text[],
	"wait_after_sequence" integer,
	"deadline" timestamp with time zone,
	"next_attempt" timestamp with time zone DEFAULT now() NOT NULL,
	"attempt" text
);
CREATE TABLE "ws_member" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"role" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"pinned_plugins" uuid[] DEFAULT '{}' NOT NULL,
	"sidebar_open_mode" text DEFAULT 'preview' NOT NULL,
	"diff_view" text DEFAULT 'unified' NOT NULL,
	"preferences" jsonb DEFAULT '{}'::jsonb NOT NULL
);
CREATE TABLE "ws_model_usage" (
	"run_id" uuid,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ai_model_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"purpose" text NOT NULL,
	"member_id" text NOT NULL,
	"target_id" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ws_model_usage_run_id_unique" UNIQUE("run_id")
);
CREATE TABLE "ws_model" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"creator_id" text NOT NULL,
	"model_id" text NOT NULL,
	"alias" text NOT NULL,
	"base_url" text NOT NULL,
	"secret" text NOT NULL,
	"key_last_4" text NOT NULL,
	"provider" text DEFAULT 'compatible' NOT NULL,
	"method" text DEFAULT 'api_key' NOT NULL,
	"scope" text DEFAULT 'workspace' NOT NULL,
	"choices" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attention_reason" text,
	"resumes_at" timestamp with time zone,
	"health_observed_at" timestamp with time zone,
	"monthly_limit" integer,
	"personal_account_key" text,
	"registration_login_id" uuid,
	"codex_home" text,
	"subscription_plan" text,
	"subscription_email" text,
	"subscription_bound" boolean DEFAULT false NOT NULL,
	"server_codex" boolean DEFAULT false NOT NULL,
	"workspace_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ws_model_personal_account_key_unique" UNIQUE("personal_account_key"),
	CONSTRAINT "ws_model_codex_home_unique" UNIQUE("codex_home")
);
CREATE TABLE "conversation_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"actor_id" text,
	"thread_id" text NOT NULL,
	"type" text NOT NULL,
	"actor_agent" text,
	"event_data" jsonb,
	"detail" text DEFAULT '' NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"read" boolean DEFAULT false NOT NULL
);
CREATE TABLE "ws_password_reset" (
	"hash" text PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
CREATE TABLE "ws_plugin_asset_operation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"instance_id" text NOT NULL,
	"revision" integer,
	"binding" text,
	"content_hash" text,
	"commit_hash" text,
	"canceled" boolean DEFAULT false NOT NULL
);
CREATE TABLE "ws_plugin_connection" (
	"workspace_id" uuid NOT NULL,
	"member_id" text NOT NULL,
	"target" text NOT NULL,
	"plugin_id" uuid,
	"endpoint" text NOT NULL,
	"sealed" text NOT NULL,
	"state_hash" text,
	"session_id" text,
	"expires_at" timestamp with time zone,
	"connected_at" timestamp with time zone,
	"account_label" text,
	CONSTRAINT "ws_plugin_connection_workspace_id_member_id_target_pk" PRIMARY KEY("workspace_id","member_id","target"),
	CONSTRAINT "ws_plugin_connection_state_hash_unique" UNIQUE("state_hash")
);
CREATE TABLE "ws_plugin_data_removal" (
	"plugin_id" uuid PRIMARY KEY NOT NULL
);
CREATE TABLE "ws_plugin_extension_default" (
	"workspace_id" uuid NOT NULL,
	"extension" text NOT NULL,
	"kind" text NOT NULL,
	"plugin_id" uuid NOT NULL,
	CONSTRAINT "ws_plugin_extension_default_workspace_id_kind_extension_pk" PRIMARY KEY("workspace_id","kind","extension")
);
CREATE TABLE "ws_plugin_media_grant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"instance_id" text NOT NULL,
	"view_id" text NOT NULL,
	"uri" text NOT NULL,
	"revision" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
CREATE TABLE "ws_plugin_member_settings" (
	"plugin_id" uuid NOT NULL,
	"member_id" text NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "ws_plugin_member_settings_plugin_id_member_id_pk" PRIMARY KEY("plugin_id","member_id")
);
CREATE TABLE "ws_plugin_prompt_request" (
	"request_id" uuid PRIMARY KEY NOT NULL,
	"prompt_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"turn_run_id" uuid,
	"turn_answer_id" text,
	"turn_bound" boolean DEFAULT false NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"parent_thread_id" text NOT NULL,
	"view_hash" text NOT NULL,
	"body_hash" text NOT NULL,
	"plugin_id" uuid NOT NULL,
	"plugin_name" text NOT NULL,
	"display_name" text NOT NULL,
	CONSTRAINT "ws_plugin_prompt_request_prompt_id_unique" UNIQUE("prompt_id"),
	CONSTRAINT "ws_plugin_prompt_request_turn_run_id_unique" UNIQUE("turn_run_id"),
	CONSTRAINT "ws_plugin_prompt_request_turn_answer_id_unique" UNIQUE("turn_answer_id")
);
CREATE TABLE "ws_plugin_received_write" (
	"instance_id" text NOT NULL,
	"write_id" uuid NOT NULL,
	"digest" text NOT NULL,
	CONSTRAINT "ws_plugin_received_write_instance_id_write_id_pk" PRIMARY KEY("instance_id","write_id")
);
CREATE TABLE "ws_plugin_release" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plugin_id" uuid NOT NULL,
	"was_active" boolean DEFAULT false NOT NULL,
	"commit_sha" text NOT NULL,
	"tree_sha" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"files" jsonb NOT NULL,
	"catalog" jsonb NOT NULL,
	CONSTRAINT "ws_plugin_release_plugin_id_tree_sha_unique" UNIQUE("plugin_id","tree_sha")
);
CREATE TABLE "ws_plugin_run_credential" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL
);
CREATE TABLE "ws_plugin_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"parent_thread_id" text,
	"answer_id" text NOT NULL,
	"run_device_hash" text,
	"tool_catalog_id" uuid,
	"retired" boolean DEFAULT false NOT NULL,
	"tools" jsonb NOT NULL
);
CREATE TABLE "ws_plugin_selected_file" (
	"instance_id" text NOT NULL,
	"project_id" text NOT NULL,
	"path" text NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "ws_plugin_selected_file_instance_id_project_id_path_source_pk" PRIMARY KEY("instance_id","project_id","path","source")
);
CREATE TABLE "ws_plugin_thread_origin" (
	"via_plugin_id" uuid,
	"thread_id" text PRIMARY KEY NOT NULL,
	"plugin_name" text NOT NULL,
	"display_name" text NOT NULL
);
CREATE TABLE "ws_plugin_tool_catalog" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" text NOT NULL,
	"device_id" text NOT NULL,
	"digest" text NOT NULL,
	"tools" jsonb NOT NULL,
	CONSTRAINT "ws_plugin_tool_catalog_workspace_id_member_id_device_id_digest_unique" UNIQUE("workspace_id","member_id","device_id","digest")
);
CREATE TABLE "ws_plugin_tool_result" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"plugin_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"plugin_name" text NOT NULL,
	"resource" text NOT NULL,
	"input" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"post_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "ws_plugin_view" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"installed_plugin_id" uuid,
	"parent_ticket" text,
	"local_reference_version" jsonb,
	"parent_instance_id" text,
	"dirty" boolean DEFAULT false NOT NULL,
	"pending_digest" text,
	"pending_revision" integer,
	"saving_only" boolean DEFAULT false NOT NULL,
	"session_id" text
);
CREATE TABLE "ws_plugin" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"project_id" text,
	"path" text NOT NULL,
	"added_by" text,
	"source_type" text,
	"prepare_error" jsonb,
	"folder_requirements" jsonb,
	"type_order" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"active_release_id" uuid NOT NULL,
	"latest_release_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"execution_location" text DEFAULT 'server' NOT NULL,
	"encrypted_env" text NOT NULL,
	CONSTRAINT "ws_plugin_workspace_id_name_unique" UNIQUE("workspace_id","name")
);
CREATE TABLE "project_private_pull_drafts" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"issue_id" text NOT NULL,
	"branch" text NOT NULL,
	"draft" boolean NOT NULL,
	"paths" text[] NOT NULL
);
CREATE TABLE "project_private_review_drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"pull_id" text NOT NULL,
	"author_id" text NOT NULL,
	"version" integer NOT NULL,
	"state" text NOT NULL,
	"content" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "project_access_jobs" (
	"project_id" text NOT NULL,
	"member_id" text NOT NULL,
	"next_attempt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_access_jobs_project_id_member_id_pk" PRIMARY KEY("project_id","member_id")
);
CREATE TABLE "project_file_paths" (
	"project_id" text NOT NULL,
	"path_hash" text NOT NULL,
	"leaves" integer NOT NULL,
	CONSTRAINT "project_file_paths_project_id_path_hash_pk" PRIMARY KEY("project_id","path_hash")
);
CREATE TABLE "project_issues" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"title_source" text DEFAULT 'manual' NOT NULL,
	"title_pending" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'todo' NOT NULL,
	"priority" text DEFAULT 'none' NOT NULL,
	"due_date" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"assignee_id" text,
	"branch" text,
	CONSTRAINT "project_issues_project_id_number_unique" UNIQUE("project_id","number")
);
CREATE TABLE "project_members" (
	"project_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_members_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);
CREATE TABLE "project_pull_requests" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"issue_id" text NOT NULL,
	"project_id" text NOT NULL,
	"number" integer NOT NULL,
	"author_id" text,
	"github_author" jsonb,
	"node_id" text NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"state" text NOT NULL,
	"head_sha" text NOT NULL,
	"merge_base_sha" text,
	"base_sha" text,
	"data_version" integer DEFAULT 0 NOT NULL,
	"head_branch" text NOT NULL,
	"pending_commit_base_sha" text,
	"base_branch" text NOT NULL,
	"mergeability" text NOT NULL,
	"checks_state" text,
	"review_required" boolean,
	"reviewers" text[] DEFAULT '{}' NOT NULL,
	"reviewer_profiles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"additions" integer NOT NULL,
	"deletions" integer NOT NULL,
	"changed_files" integer NOT NULL,
	"discussion_pending" boolean DEFAULT true NOT NULL,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_pull_requests_project_id_number_unique" UNIQUE("project_id","number")
);
CREATE TABLE "project_reviews" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"pull_id" text NOT NULL,
	"github_id" text NOT NULL,
	"author_id" text,
	"verdict" text NOT NULL,
	"head_sha" text NOT NULL,
	CONSTRAINT "project_reviews_pull_id_github_id_unique" UNIQUE("pull_id","github_id")
);
CREATE TABLE "projects" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"identifier" text NOT NULL,
	"repository" text NOT NULL,
	"repository_id" text NOT NULL,
	"repository_installed" boolean,
	"archived" boolean DEFAULT false NOT NULL,
	"default_branch" text NOT NULL,
	"files_commit_sha" text,
	"file_paths_indexed" boolean DEFAULT false NOT NULL,
	"pulls_updated_through" timestamp with time zone,
	"visibility" text NOT NULL,
	"last_issue_number" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "projects_workspace_id_identifier_unique" UNIQUE("workspace_id","identifier"),
	CONSTRAINT "projects_workspace_id_repository_id_unique" UNIQUE("workspace_id","repository_id")
);
CREATE TABLE "project_pull_activities" (
	"id" text PRIMARY KEY NOT NULL,
	"pull_id" text NOT NULL,
	"kind" text NOT NULL,
	"actor_id" text,
	"details" jsonb,
	"head_sha" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "project_pull_description_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"issue_id" text NOT NULL,
	"member_id" text NOT NULL,
	"input_hash" text,
	"prompt" text,
	"state" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_attempt" timestamp with time zone DEFAULT now() NOT NULL,
	"wait_after_sequence" integer,
	"attempt" text
);
CREATE TABLE "project_pull_summaries" (
	"pull_id" text PRIMARY KEY NOT NULL,
	"head_sha" text NOT NULL,
	"sections" jsonb NOT NULL
);
CREATE TABLE "project_pull_summary_jobs" (
	"pull_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"member_id" text NOT NULL,
	"head_sha" text NOT NULL,
	"require_write" boolean NOT NULL,
	"source" jsonb,
	"failed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_attempt" timestamp with time zone DEFAULT now() NOT NULL,
	"wait_after_sequence" integer,
	"attempt" text
);
CREATE TABLE "ws_queue_receipt" (
	"run_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"result" jsonb NOT NULL,
	CONSTRAINT "ws_queue_receipt_run_id_request_id_pk" PRIMARY KEY("run_id","request_id")
);
CREATE TABLE "ws_queued_prompt" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"prompt_id" text NOT NULL,
	"position" serial NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"settings" jsonb NOT NULL,
	CONSTRAINT "ws_queued_prompt_prompt_id_unique" UNIQUE("prompt_id")
);
CREATE TABLE "project_repository_grants" (
	"project_id" text NOT NULL,
	"member_id" text NOT NULL,
	"login" text NOT NULL,
	"previous" text,
	"verified_prior" boolean DEFAULT false NOT NULL,
	"inherited" boolean,
	"managed" boolean DEFAULT false NOT NULL,
	"invitation" integer,
	"state" text NOT NULL,
	CONSTRAINT "project_repository_grants_project_id_member_id_pk" PRIMARY KEY("project_id","member_id")
);
CREATE TABLE "ws_run_result_sync" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"recorded_ids" uuid[] DEFAULT '{}' NOT NULL,
	"terminal_seq" integer NOT NULL,
	"pending_seq" integer NOT NULL,
	"results" jsonb NOT NULL,
	"base_sequence" integer NOT NULL,
	"base_body_hash" text NOT NULL,
	"session_id" text,
	"token_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ws_run_result_sync_token_hash_unique" UNIQUE("token_hash")
);
CREATE TABLE "saved_threads" (
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"completed" boolean DEFAULT false NOT NULL,
	"saved_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_threads_user_id_thread_id_pk" PRIMARY KEY("user_id","thread_id")
);
CREATE TABLE "ws_server_login" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" text NOT NULL,
	"session_id" text NOT NULL,
	"target_id" uuid,
	"succeeded" boolean DEFAULT false NOT NULL,
	"previous_email" text,
	"account_email" text,
	"plan" text,
	"choices" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expires_at" timestamp with time zone
);
CREATE TABLE "ws_session" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"device_name" text,
	"client" text DEFAULT 'web' NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ws_session_token_unique" UNIQUE("token")
);
CREATE TABLE "ws_session_request" (
	"session_id" uuid NOT NULL,
	"request_key" text NOT NULL,
	"revision" integer NOT NULL,
	"state" text NOT NULL,
	"display" jsonb NOT NULL,
	"cursor" bigserial NOT NULL,
	CONSTRAINT "ws_session_request_session_id_request_key_pk" PRIMARY KEY("session_id","request_key")
);
CREATE TABLE "ws_side_branch" (
	"child_id" text PRIMARY KEY NOT NULL,
	"parent_ai_thread_id" text NOT NULL,
	"base_run_id" uuid,
	"before_prompt_id" text,
	"manifest_hash" text NOT NULL
);
CREATE TABLE "ws_side_item_version" (
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"revision" integer NOT NULL,
	"entry" jsonb NOT NULL,
	CONSTRAINT "ws_side_item_version_run_id_seq_revision_pk" PRIMARY KEY("run_id","seq","revision")
);
CREATE TABLE "ws_side_passage" (
	"child_id" text NOT NULL,
	"position" integer NOT NULL,
	"post_id" text NOT NULL,
	"passage" jsonb NOT NULL,
	CONSTRAINT "ws_side_passage_child_id_position_pk" PRIMARY KEY("child_id","position")
);
CREATE TABLE "ws_side_post_version" (
	"post_id" text NOT NULL,
	"hash" text NOT NULL,
	"revision" integer NOT NULL,
	"edited_at" timestamp with time zone,
	CONSTRAINT "ws_side_post_version_post_id_hash_revision_pk" PRIMARY KEY("post_id","hash","revision")
);
CREATE TABLE "ws_thread_context" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"body_hash" text,
	"body_summary" text,
	"body_edited_by" text,
	"body_updated_at" timestamp with time zone,
	"following_hash" text,
	"following_summary" text,
	"following_edited_by" text,
	"following_updated_at" timestamp with time zone,
	"covered_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "thread_file_mentions" (
	"thread_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"token" text NOT NULL,
	"body_hash" text NOT NULL,
	"project_id" text,
	"path" text,
	"line" bigint,
	CONSTRAINT "thread_file_mentions_thread_id_ordinal_pk" PRIMARY KEY("thread_id","ordinal")
);
CREATE TABLE "thread_follows" (
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"following" boolean NOT NULL,
	CONSTRAINT "thread_follows_user_id_thread_id_pk" PRIMARY KEY("user_id","thread_id")
);
CREATE TABLE "thread_mentions" (
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "thread_mentions_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id")
);
CREATE TABLE "ws_thread_prompt_choice" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"run_id" uuid,
	"revision" integer NOT NULL,
	"settings" jsonb NOT NULL
);
CREATE TABLE "thread_reactions" (
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"emoji" text NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_reactions_thread_id_user_id_emoji_pk" PRIMARY KEY("thread_id","user_id","emoji")
);
CREATE TABLE "thread_reads" (
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"read_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"reply_created_at" timestamp(3) with time zone,
	"reply_id" text,
	CONSTRAINT "thread_reads_user_id_thread_id_pk" PRIMARY KEY("user_id","thread_id")
);
CREATE TABLE "thread_team_mentions" (
	"thread_id" text NOT NULL,
	"organization" text NOT NULL,
	"slug" text NOT NULL,
	CONSTRAINT "thread_team_mentions_thread_id_organization_slug_pk" PRIMARY KEY("thread_id","organization","slug")
);
CREATE TABLE "threads" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"parent_thread_id" text,
	"root_id" text NOT NULL,
	"path" text[] NOT NULL,
	"author_id" text,
	"github_author" jsonb,
	"type" text DEFAULT 'thread' NOT NULL,
	"activity" jsonb,
	"author_agent" text,
	"agent_post_kind" text,
	"sync_revision" integer DEFAULT 0 NOT NULL,
	"body" text NOT NULL,
	"is_private" boolean NOT NULL,
	"send_to_channel" boolean DEFAULT false NOT NULL,
	"source_thread_id" text,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp(3) with time zone,
	"edited_at" timestamp(3) with time zone,
	"deleted_at" timestamp(3) with time zone,
	CONSTRAINT "threads_author_attribution" CHECK ("threads"."author_id" is not null or ("threads"."github_author" is not null and not "threads"."is_private"))
);
CREATE TABLE "ws_used_widget_result_id" (
	"id" uuid PRIMARY KEY NOT NULL
);
CREATE TABLE "ws_user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ws_user_email_unique" UNIQUE("email")
);
CREATE TABLE "ws_verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE "ws_workspace" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"singleton" boolean DEFAULT true NOT NULL,
	"name" text NOT NULL,
	"sequence" integer DEFAULT 0 NOT NULL,
	"model_fallback_order" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "ws_workspace_singleton_unique" UNIQUE("singleton")
);
ALTER TABLE "ws_credential" ADD CONSTRAINT "ws_credential_user_id_ws_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."ws_user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_agent_action_call" ADD CONSTRAINT "ws_agent_action_call_run_id_ws_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ws_agent_run"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_agent_action_call" ADD CONSTRAINT "ws_agent_action_call_decided_by_ws_member_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."ws_member"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ws_agent_action_confirmation" ADD CONSTRAINT "ws_agent_action_confirmation_run_id_ws_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ws_agent_run"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_agent_run_item" ADD CONSTRAINT "ws_agent_run_item_run_id_ws_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ws_agent_run"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_agent_run" ADD CONSTRAINT "ws_agent_run_workspace_id_ws_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ws_workspace"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_agent_run" ADD CONSTRAINT "ws_agent_run_owner_id_ws_member_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."ws_member"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ws_agent_run" ADD CONSTRAINT "ws_agent_run_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_agent_run" ADD CONSTRAINT "ws_agent_run_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "ws_agent_run" ADD CONSTRAINT "ws_agent_run_answer_id_threads_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "thread_attachment_parts" ADD CONSTRAINT "thread_attachment_parts_attachment_id_thread_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."thread_attachments"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "thread_attachment_refs" ADD CONSTRAINT "thread_attachment_refs_attachment_id_thread_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."thread_attachments"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "thread_attachment_refs" ADD CONSTRAINT "thread_attachment_refs_post_id_threads_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "thread_attachments" ADD CONSTRAINT "thread_attachments_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "thread_attachments" ADD CONSTRAINT "thread_attachments_agent_thread_id_threads_id_fk" FOREIGN KEY ("agent_thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_avatar" ADD CONSTRAINT "ws_avatar_member_id_ws_user_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ws_user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_channel_context" ADD CONSTRAINT "ws_channel_context_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "channel_event_replies" ADD CONSTRAINT "channel_event_replies_reply_id_threads_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "channel_events" ADD CONSTRAINT "channel_events_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "channel_events" ADD CONSTRAINT "channel_events_source_channel_id_channels_id_fk" FOREIGN KEY ("source_channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_deferred_github_pulls" ADD CONSTRAINT "project_deferred_github_pulls_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_agent_session" ADD CONSTRAINT "ws_agent_session_session_id_ws_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."ws_session"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_device_catalog" ADD CONSTRAINT "ws_plugin_device_catalog_release_id_ws_plugin_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."ws_plugin_release"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_device_catalog" ADD CONSTRAINT "ws_plugin_device_catalog_member_id_ws_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ws_member"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_event" ADD CONSTRAINT "ws_event_workspace_id_ws_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ws_workspace"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "file_channels" ADD CONSTRAINT "file_channels_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "file_channels" ADD CONSTRAINT "file_channels_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "file_comment_anchors" ADD CONSTRAINT "file_comment_anchors_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "file_thread_activity" ADD CONSTRAINT "file_thread_activity_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "file_thread_activity" ADD CONSTRAINT "file_thread_activity_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_github_discussion_posts" ADD CONSTRAINT "project_github_discussion_posts_pull_id_project_pull_requests_thread_id_fk" FOREIGN KEY ("pull_id") REFERENCES "public"."project_pull_requests"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_github_webhook_deliveries" ADD CONSTRAINT "project_github_webhook_deliveries_workspace_id_project_github_apps_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."project_github_apps"("workspace_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_github_webhook_keys" ADD CONSTRAINT "project_github_webhook_keys_workspace_id_project_github_apps_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."project_github_apps"("workspace_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_github_webhook_state" ADD CONSTRAINT "project_github_webhook_state_workspace_id_project_github_webhook_keys_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."project_github_webhook_keys"("workspace_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_harness_session" ADD CONSTRAINT "ws_harness_session_ai_thread_id_threads_id_fk" FOREIGN KEY ("ai_thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_inline_comments" ADD CONSTRAINT "project_inline_comments_review_id_project_reviews_thread_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."project_reviews"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_invitation" ADD CONSTRAINT "ws_invitation_workspace_id_ws_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ws_workspace"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ws_invitation" ADD CONSTRAINT "ws_invitation_creator_id_ws_user_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."ws_user"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_issue_completion_receipts" ADD CONSTRAINT "project_issue_completion_receipts_issue_id_project_issues_thread_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."project_issues"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_issue_generation_jobs" ADD CONSTRAINT "project_issue_generation_jobs_thread_id_project_issues_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."project_issues"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_member" ADD CONSTRAINT "ws_member_id_ws_user_id_fk" FOREIGN KEY ("id") REFERENCES "public"."ws_user"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ws_member" ADD CONSTRAINT "ws_member_workspace_id_ws_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ws_workspace"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ws_model_usage" ADD CONSTRAINT "ws_model_usage_ai_model_id_ws_model_id_fk" FOREIGN KEY ("ai_model_id") REFERENCES "public"."ws_model"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_model_usage" ADD CONSTRAINT "ws_model_usage_member_id_ws_user_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ws_user"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ws_model" ADD CONSTRAINT "ws_model_workspace_id_ws_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ws_workspace"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ws_model" ADD CONSTRAINT "ws_model_creator_id_ws_user_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."ws_user"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "conversation_notifications" ADD CONSTRAINT "conversation_notifications_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_password_reset" ADD CONSTRAINT "ws_password_reset_member_id_ws_user_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ws_user"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ws_plugin_asset_operation" ADD CONSTRAINT "ws_plugin_asset_operation_instance_id_ws_plugin_view_id_fk" FOREIGN KEY ("instance_id") REFERENCES "public"."ws_plugin_view"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_connection" ADD CONSTRAINT "ws_plugin_connection_workspace_id_ws_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ws_workspace"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_connection" ADD CONSTRAINT "ws_plugin_connection_member_id_ws_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ws_member"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_connection" ADD CONSTRAINT "ws_plugin_connection_plugin_id_ws_plugin_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."ws_plugin"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_connection" ADD CONSTRAINT "ws_plugin_connection_session_id_ws_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."ws_session"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_extension_default" ADD CONSTRAINT "ws_plugin_extension_default_plugin_id_ws_plugin_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."ws_plugin"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_media_grant" ADD CONSTRAINT "ws_plugin_media_grant_instance_id_ws_plugin_view_id_fk" FOREIGN KEY ("instance_id") REFERENCES "public"."ws_plugin_view"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_member_settings" ADD CONSTRAINT "ws_plugin_member_settings_plugin_id_ws_plugin_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."ws_plugin"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_member_settings" ADD CONSTRAINT "ws_plugin_member_settings_member_id_ws_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ws_member"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_prompt_request" ADD CONSTRAINT "ws_plugin_prompt_request_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_prompt_request" ADD CONSTRAINT "ws_plugin_prompt_request_parent_thread_id_threads_id_fk" FOREIGN KEY ("parent_thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_received_write" ADD CONSTRAINT "ws_plugin_received_write_instance_id_ws_plugin_view_id_fk" FOREIGN KEY ("instance_id") REFERENCES "public"."ws_plugin_view"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_release" ADD CONSTRAINT "ws_plugin_release_plugin_id_ws_plugin_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."ws_plugin"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_run_credential" ADD CONSTRAINT "ws_plugin_run_credential_token_hash_ws_agent_session_token_hash_fk" FOREIGN KEY ("token_hash") REFERENCES "public"."ws_agent_session"("token_hash") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_run_credential" ADD CONSTRAINT "ws_plugin_run_credential_run_id_ws_plugin_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ws_plugin_run"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_run" ADD CONSTRAINT "ws_plugin_run_workspace_id_ws_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ws_workspace"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_run" ADD CONSTRAINT "ws_plugin_run_member_id_ws_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ws_member"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_run" ADD CONSTRAINT "ws_plugin_run_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_run" ADD CONSTRAINT "ws_plugin_run_tool_catalog_id_ws_plugin_tool_catalog_id_fk" FOREIGN KEY ("tool_catalog_id") REFERENCES "public"."ws_plugin_tool_catalog"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ws_plugin_selected_file" ADD CONSTRAINT "ws_plugin_selected_file_instance_id_ws_plugin_view_id_fk" FOREIGN KEY ("instance_id") REFERENCES "public"."ws_plugin_view"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_thread_origin" ADD CONSTRAINT "ws_plugin_thread_origin_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_tool_catalog" ADD CONSTRAINT "ws_plugin_tool_catalog_workspace_id_ws_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ws_workspace"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_tool_catalog" ADD CONSTRAINT "ws_plugin_tool_catalog_member_id_ws_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ws_member"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_tool_result" ADD CONSTRAINT "ws_plugin_tool_result_run_id_ws_plugin_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ws_plugin_run"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_tool_result" ADD CONSTRAINT "ws_plugin_tool_result_post_id_threads_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_view" ADD CONSTRAINT "ws_plugin_view_workspace_id_ws_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ws_workspace"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_view" ADD CONSTRAINT "ws_plugin_view_parent_instance_id_ws_plugin_view_id_fk" FOREIGN KEY ("parent_instance_id") REFERENCES "public"."ws_plugin_view"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_plugin_view" ADD CONSTRAINT "ws_plugin_view_session_id_ws_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."ws_session"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_private_pull_drafts" ADD CONSTRAINT "project_private_pull_drafts_issue_id_project_issues_thread_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."project_issues"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_private_review_drafts" ADD CONSTRAINT "project_private_review_drafts_pull_id_project_pull_requests_thread_id_fk" FOREIGN KEY ("pull_id") REFERENCES "public"."project_pull_requests"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_access_jobs" ADD CONSTRAINT "project_access_jobs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_file_paths" ADD CONSTRAINT "project_file_paths_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_issues" ADD CONSTRAINT "project_issues_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_pull_requests" ADD CONSTRAINT "project_pull_requests_issue_id_project_issues_thread_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."project_issues"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_pull_requests" ADD CONSTRAINT "project_pull_requests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_reviews" ADD CONSTRAINT "project_reviews_pull_id_project_pull_requests_thread_id_fk" FOREIGN KEY ("pull_id") REFERENCES "public"."project_pull_requests"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_pull_activities" ADD CONSTRAINT "project_pull_activities_pull_id_project_pull_requests_thread_id_fk" FOREIGN KEY ("pull_id") REFERENCES "public"."project_pull_requests"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_pull_description_jobs" ADD CONSTRAINT "project_pull_description_jobs_issue_id_project_issues_thread_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."project_issues"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_pull_summaries" ADD CONSTRAINT "project_pull_summaries_pull_id_project_pull_requests_thread_id_fk" FOREIGN KEY ("pull_id") REFERENCES "public"."project_pull_requests"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_pull_summary_jobs" ADD CONSTRAINT "project_pull_summary_jobs_pull_id_project_pull_requests_thread_id_fk" FOREIGN KEY ("pull_id") REFERENCES "public"."project_pull_requests"("thread_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_queue_receipt" ADD CONSTRAINT "ws_queue_receipt_run_id_ws_queued_prompt_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ws_queued_prompt"("run_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_queued_prompt" ADD CONSTRAINT "ws_queued_prompt_run_id_ws_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ws_agent_run"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_queued_prompt" ADD CONSTRAINT "ws_queued_prompt_prompt_id_threads_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "project_repository_grants" ADD CONSTRAINT "project_repository_grants_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_run_result_sync" ADD CONSTRAINT "ws_run_result_sync_run_id_ws_plugin_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ws_plugin_run"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_run_result_sync" ADD CONSTRAINT "ws_run_result_sync_session_id_ws_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."ws_session"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "saved_threads" ADD CONSTRAINT "saved_threads_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_server_login" ADD CONSTRAINT "ws_server_login_workspace_id_ws_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ws_workspace"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_server_login" ADD CONSTRAINT "ws_server_login_member_id_ws_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ws_member"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_server_login" ADD CONSTRAINT "ws_server_login_target_id_ws_model_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."ws_model"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_session" ADD CONSTRAINT "ws_session_user_id_ws_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."ws_user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_session_request" ADD CONSTRAINT "ws_session_request_session_id_ws_harness_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."ws_harness_session"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_side_branch" ADD CONSTRAINT "ws_side_branch_child_id_threads_id_fk" FOREIGN KEY ("child_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_side_branch" ADD CONSTRAINT "ws_side_branch_parent_ai_thread_id_threads_id_fk" FOREIGN KEY ("parent_ai_thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_side_branch" ADD CONSTRAINT "ws_side_branch_base_run_id_ws_agent_run_id_fk" FOREIGN KEY ("base_run_id") REFERENCES "public"."ws_agent_run"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "ws_side_branch" ADD CONSTRAINT "ws_side_branch_before_prompt_id_threads_id_fk" FOREIGN KEY ("before_prompt_id") REFERENCES "public"."threads"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "ws_side_item_version" ADD CONSTRAINT "ws_side_item_version_run_id_ws_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ws_agent_run"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_side_passage" ADD CONSTRAINT "ws_side_passage_child_id_ws_side_branch_child_id_fk" FOREIGN KEY ("child_id") REFERENCES "public"."ws_side_branch"("child_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_side_passage" ADD CONSTRAINT "ws_side_passage_post_id_threads_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_side_post_version" ADD CONSTRAINT "ws_side_post_version_post_id_threads_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_thread_context" ADD CONSTRAINT "ws_thread_context_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "thread_file_mentions" ADD CONSTRAINT "thread_file_mentions_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "thread_file_mentions" ADD CONSTRAINT "thread_file_mentions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "thread_follows" ADD CONSTRAINT "thread_follows_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "thread_mentions" ADD CONSTRAINT "thread_mentions_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_thread_prompt_choice" ADD CONSTRAINT "ws_thread_prompt_choice_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ws_thread_prompt_choice" ADD CONSTRAINT "ws_thread_prompt_choice_run_id_ws_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ws_agent_run"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "thread_reactions" ADD CONSTRAINT "thread_reactions_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "thread_reads" ADD CONSTRAINT "thread_reads_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "thread_team_mentions" ADD CONSTRAINT "thread_team_mentions_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "threads" ADD CONSTRAINT "threads_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "threads" ADD CONSTRAINT "threads_parent_thread_id_threads_id_fk" FOREIGN KEY ("parent_thread_id") REFERENCES "public"."threads"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "threads" ADD CONSTRAINT "threads_source_thread_id_threads_id_fk" FOREIGN KEY ("source_thread_id") REFERENCES "public"."threads"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "ws_agent_run_item_run_id_cursor_index" ON "ws_agent_run_item" USING btree ("run_id","cursor");
CREATE INDEX "ws_agent_run_project" ON "ws_agent_run" USING btree ("project_id") WHERE "ws_agent_run"."project_id" is not null;
CREATE UNIQUE INDEX "ws_current_agent_answer" ON "ws_agent_run" USING btree ("answer_id") WHERE not "ws_agent_run"."retired";
CREATE INDEX "thread_attachment_refs_post" ON "thread_attachment_refs" USING btree ("post_id");
CREATE INDEX "thread_attachments_post" ON "thread_attachments" USING btree ("thread_id");
CREATE INDEX "thread_attachments_expires" ON "thread_attachments" USING btree ("created_at") WHERE "thread_attachments"."thread_id" is null;
CREATE INDEX "channel_event_replies_pending" ON "channel_event_replies" USING btree ("thread_id") WHERE not "channel_event_replies"."counted";
CREATE INDEX "channel_events_feed" ON "channel_events" USING btree ("channel_id","created_at","id");
CREATE INDEX "channel_events_thread" ON "channel_events" USING btree ("thread_id");
CREATE UNIQUE INDEX "channel_events_posted" ON "channel_events" USING btree ("channel_id","thread_id") WHERE "channel_events"."type" = 'thread_posted';
CREATE UNIQUE INDEX "channels_room_name" ON "channels" USING btree ("workspace_id",coalesce("project_id", ''),lower("name")) WHERE "channels"."type" in ('workspace','project');
CREATE UNIQUE INDEX "channels_default" ON "channels" USING btree ("workspace_id",coalesce("project_id", '')) WHERE "channels"."is_default";
CREATE UNIQUE INDEX "channels_folder_main" ON "channels" USING btree ("workspace_id","project_id","folder_path") WHERE "channels"."type" = 'project' and "channels"."is_main" and not "channels"."archived";
CREATE UNIQUE INDEX "channels_direct_key" ON "channels" USING btree ("workspace_id","direct_key");
CREATE UNIQUE INDEX "ws_event_sequence" ON "ws_event" USING btree ("workspace_id","sequence");
CREATE INDEX "file_thread_activity_channel_id_posted_at_thread_id_index" ON "file_thread_activity" USING btree ("channel_id","posted_at","thread_id");
CREATE UNIQUE INDEX "ws_invite_creator_request" ON "ws_invitation" USING btree ("creator_id","request_id");
CREATE UNIQUE INDEX "ws_pending_invite_email" ON "ws_invitation" USING btree ("email") WHERE "ws_invitation"."status" = 'pending';
CREATE INDEX "project_issue_generation_jobs_next_attempt_index" ON "project_issue_generation_jobs" USING btree ("next_attempt");
CREATE INDEX "project_issue_generation_jobs_deadline_index" ON "project_issue_generation_jobs" USING btree ("deadline");
CREATE UNIQUE INDEX "ws_single_owner" ON "ws_member" USING btree ("workspace_id") WHERE "ws_member"."role" = 'owner';
CREATE INDEX "conversation_notifications_user_at" ON "conversation_notifications" USING btree ("user_id","created_at");
CREATE INDEX "ws_plugin_asset_operation_instance_id_index" ON "ws_plugin_asset_operation" USING btree ("instance_id");
CREATE INDEX "ws_plugin_media_grant_instance_id_index" ON "ws_plugin_media_grant" USING btree ("instance_id");
CREATE INDEX "ws_plugin_media_grant_expires_at_index" ON "ws_plugin_media_grant" USING btree ("expires_at");
CREATE INDEX "ws_plugin_run_credential_run_id_index" ON "ws_plugin_run_credential" USING btree ("run_id");
CREATE UNIQUE INDEX "ws_current_plugin_answer" ON "ws_plugin_run" USING btree ("answer_id") WHERE not "ws_plugin_run"."retired";
CREATE INDEX "ws_plugin_run_thread_id_index" ON "ws_plugin_run" USING btree ("thread_id");
CREATE INDEX "ws_plugin_run_member_id_index" ON "ws_plugin_run" USING btree ("member_id");
CREATE INDEX "ws_plugin_run_workspace_id_index" ON "ws_plugin_run" USING btree ("workspace_id");
CREATE INDEX "ws_plugin_tool_result_run_id_index" ON "ws_plugin_tool_result" USING btree ("run_id");
CREATE INDEX "ws_plugin_tool_result_post_id_index" ON "ws_plugin_tool_result" USING btree ("post_id");
CREATE INDEX "ws_plugin_tool_result_created_at_index" ON "ws_plugin_tool_result" USING btree ("created_at");
CREATE INDEX "ws_plugin_view_workspace_id_index" ON "ws_plugin_view" USING btree ("workspace_id");
CREATE INDEX "ws_plugin_view_session_id_index" ON "ws_plugin_view" USING btree ("session_id");
CREATE INDEX "ws_plugin_view_installed_plugin_id_index" ON "ws_plugin_view" USING btree ("installed_plugin_id");
CREATE INDEX "ws_plugin_view_parent_instance_id_index" ON "ws_plugin_view" USING btree ("parent_instance_id");
CREATE UNIQUE INDEX "ws_plugin_bundled_key" ON "ws_plugin" USING btree ("workspace_id","path") WHERE "ws_plugin"."source_type"='bundled';
CREATE INDEX "project_private_review_drafts_pull_id_author_id_state_index" ON "project_private_review_drafts" USING btree ("pull_id","author_id","state");
CREATE INDEX "project_issues_assignee_id_index" ON "project_issues" USING btree ("assignee_id");
CREATE INDEX "project_members_user_id_index" ON "project_members" USING btree ("user_id");
CREATE INDEX "project_pull_requests_issue_id_index" ON "project_pull_requests" USING btree ("issue_id");
CREATE INDEX "project_pull_activities_pull_id_index" ON "project_pull_activities" USING btree ("pull_id");
CREATE INDEX "project_pull_description_jobs_workspace_id_state_created_at_index" ON "project_pull_description_jobs" USING btree ("workspace_id","state","created_at");
CREATE INDEX "project_pull_description_jobs_issue_id_index" ON "project_pull_description_jobs" USING btree ("issue_id");
CREATE INDEX "project_pull_summary_jobs_workspace_id_next_attempt_index" ON "project_pull_summary_jobs" USING btree ("workspace_id","next_attempt");
CREATE INDEX "ws_queued_prompt_thread_id_position_index" ON "ws_queued_prompt" USING btree ("thread_id","position");
CREATE UNIQUE INDEX "ws_server_login_target" ON "ws_server_login" USING btree ("target_id") WHERE not "ws_server_login"."succeeded";
CREATE UNIQUE INDEX "ws_server_login_new" ON "ws_server_login" USING btree ("workspace_id","member_id") WHERE "ws_server_login"."target_id" is null;
CREATE INDEX "ws_session_request_session_id_cursor_index" ON "ws_session_request" USING btree ("session_id","cursor");
CREATE INDEX "thread_file_mentions_project" ON "thread_file_mentions" USING btree ("project_id");
CREATE INDEX "thread_file_mentions_path" ON "thread_file_mentions" USING hash ("path");
CREATE INDEX "threads_channel_time" ON "threads" USING btree ("channel_id","created_at","id");
CREATE INDEX "threads_parent" ON "threads" USING btree ("parent_thread_id");
CREATE INDEX "threads_root" ON "threads" USING btree ("root_id");
CREATE INDEX "threads_source" ON "threads" USING btree ("source_thread_id");

CREATE OR REPLACE FUNCTION ws_remember_side_post_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE content text := old.body;
BEGIN
  IF old.deleted_at IS NOT NULL OR old.body = '' THEN RETURN new; END IF;
  IF old.agent_post_kind IS NULL AND NOT EXISTS (
    SELECT 1 FROM threads a WHERE a.id = ANY(old.path) AND a.agent_post_kind = 'thread'
  ) THEN RETURN new; END IF;
  IF old.agent_post_kind = 'answer' THEN
    IF NOT EXISTS (SELECT 1 FROM ws_agent_run r WHERE r.answer_id = old.id AND r.state = 'completed') THEN RETURN new; END IF;
    content := regexp_replace(content, '^<details><summary>Work summary</summary>\n\n.*?\n\n</details>(\n\n)?', '', 's');
  END IF;
  INSERT INTO ws_side_post_version (post_id, hash, revision, edited_at)
    VALUES (old.id, encode(sha256(convert_to(content, 'UTF8')), 'hex'), old.sync_revision, old.edited_at)
    ON CONFLICT DO NOTHING;
  RETURN new;
END $$;

CREATE OR REPLACE TRIGGER ws_side_post_edited BEFORE UPDATE OF body ON threads
  FOR EACH ROW WHEN (old.body IS DISTINCT FROM new.body) EXECUTE FUNCTION ws_remember_side_post_version();
