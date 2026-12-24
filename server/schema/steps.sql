-- 135 ScheduledTaskGateScript
ALTER TABLE scheduled_tasks ADD COLUMN gate_script TEXT;

-- 136 DropUnusedNodeAndTurnItemIndexes
DROP INDEX IF EXISTS orchestration_v2_projection_nodes_parent_idx;
DROP INDEX IF EXISTS orchestration_v2_projection_nodes_provider_turn_idx;
DROP INDEX IF EXISTS orchestration_v2_projection_turn_items_provider_turn_idx;

-- 137 EffectClaimIndex
DROP INDEX IF EXISTS orchestration_v2_effect_outbox_claim_idx;
CREATE INDEX orchestration_v2_effect_outbox_claim_idx
    ON orchestration_v2_effect_outbox(status, available_at, created_at, effect_id)
  ;

-- 138 ActiveShellIndexDelegatedFrom
DROP INDEX IF EXISTS orchestration_v2_projection_threads_active_shell_idx;
CREATE INDEX orchestration_v2_projection_threads_active_shell_idx
    ON orchestration_v2_projection_threads(
      updated_at,
      thread_id,
      project_id,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.relationshipToParent') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.parentThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.sideChat') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.environmentId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.threadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.title') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledOverride') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.pinnedAt') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.pinOrderKey') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.snoozedUntil') END,
      CASE WHEN json_valid(payload_json) THEN json_type(payload_json, '$.pullRequests[0]') END
    )
    WHERE deleted_at IS NULL AND archived_at IS NULL
  ;

-- 139 TurnItemFoldPlanningIndexes
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_window_ordinal_idx
    ON orchestration_v2_projection_turn_items(
      thread_id, ordinal, turn_item_id, run_id, type, status, node_id, inline_work_output
    )
    WHERE inline_work_output >= 0
  ;
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_fold_run_idx
    ON orchestration_v2_projection_turn_items(
      run_id, ordinal, turn_item_id, thread_id, type, status, node_id, parent_item_id,
      inline_work_output
    )
    WHERE inline_work_output >= 0
  ;
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_nodes_root_idx
    ON orchestration_v2_projection_nodes(node_id, root_node_id)
    WHERE root_node_id IS NOT NULL
  ;

-- 140 LimitRecoveryWakeIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_limit_recovery_wake_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.limitRecovery.resetAt') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.snoozedUntil') END
    )
    WHERE deleted_at IS NULL
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.limitRecovery.autoResume') END = 1
  ;

-- 141 PendingHandoffIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_pending_handoff_idx
    ON orchestration_v2_projection_threads(updated_at, thread_id)
    WHERE deleted_at IS NULL AND archived_at IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.handoff.state') END)
        IN ('pending', 'departing')
  ;

-- 142 ThreadWorktreeLookupIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_worktree_lookup_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END,
      project_id,
      thread_id,
      archived_at
    )
    WHERE deleted_at IS NULL
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END IS NOT NULL
  ;

-- 143 IssueThreadIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_issues_idx
    ON orchestration_v2_projection_threads(updated_at DESC, thread_id ASC)
    WHERE deleted_at IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_type(payload_json, '$.issues[0]') END) IS NOT NULL
  ;

-- 144 ScheduledTaskSendMode
ALTER TABLE scheduled_tasks ADD COLUMN send_mode TEXT NOT NULL DEFAULT 'queue';
ALTER TABLE scheduled_tasks ADD COLUMN last_run_queued INTEGER NOT NULL DEFAULT 0;

-- 145 SubagentResultTransferIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_context_transfers_subagent_result_idx
    ON orchestration_v2_projection_context_transfers(source_thread_id, target_thread_id)
    WHERE type = 'subagent_result'
  ;

-- 146 EffectOutboxPruneIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_effect_outbox_prune_settled_idx
    ON orchestration_v2_effect_outbox(status, completed_at)
    WHERE status IN ('succeeded', 'cancelled')
  ;

-- 147 WorkflowStepThreadIndex
CREATE INDEX IF NOT EXISTS workflow_steps_thread
    ON workflow_steps (run_id, started_at)
    WHERE thread_id IS NOT NULL
  ;

-- 148 HomeWidgets
CREATE TABLE IF NOT EXISTS home_widgets (
      widget_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      elements_json TEXT NOT NULL,
      thread_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  ;

-- 149 HomeWidgetInlineWorkOutput
UPDATE orchestration_v2_projection_turn_items
    SET inline_work_output = 1
    WHERE thread_id IN (
        SELECT thread_id FROM orchestration_v2_projection_threads WHERE updated_at >= '2026-12-15'
      )
      AND updated_at >= '2026-12-15' AND type = 'dynamic_tool' AND inline_work_output = 0
      AND payload_json LIKE '%"toolName":"%t3_widget_set"%'
  ;

-- 150 ActiveThreadGroupIndex
CREATE INDEX orchestration_v2_projection_threads_active_group_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END,
      updated_at, thread_id
    )
    WHERE deleted_at IS NULL AND archived_at IS NULL
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END IS NOT NULL
  ;

-- 151 WebhookTaskDueIndex
CREATE INDEX idx_webhook_pending_task_due
    ON scheduled_task_webhook_pending(task_id, due_at)
  ;

-- 152 GuestShareLookupIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_guest_share_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.guestShare.id') END
    )
    WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.guestShare.id') END IS NOT NULL
  ;

-- 153 RunUpdatedEventIndex
CREATE INDEX IF NOT EXISTS orchestration_events_v2_run_updated_idx
    ON orchestration_events(stream_id, sequence)
    WHERE application_event_version = 2
      AND aggregate_kind = 'thread'
      AND event_type = 'run.updated'
  ;

-- 154 WorkflowRunsByWorkflowIndex
CREATE INDEX IF NOT EXISTS workflow_runs_workflow_started
    ON workflow_runs (workflow, started_at)
  ;

-- 155 WorkflowExpiryIndexes
CREATE INDEX IF NOT EXISTS workflow_mail_expires_at
    ON workflow_mail (expires_at)
  ;
CREATE INDEX IF NOT EXISTS workflow_signals_kept_until
    ON workflow_signals (kept_until)
  ;

-- 156 WorkflowRunningStepIndex
CREATE INDEX IF NOT EXISTS workflow_steps_running
    ON workflow_steps (run_id, started_at)
    WHERE status = 'running'
  ;

-- 157 FreshContextRunIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_fresh_context_idx
    ON orchestration_v2_projection_runs(thread_id, ordinal)
    WHERE json_valid(payload_json)
      AND json_extract(payload_json, '$.freshContext') = 1
  ;

-- 158 WorkflowRunsParentWaitIndex
DROP INDEX IF EXISTS workflow_runs_parent;
CREATE INDEX IF NOT EXISTS workflow_runs_parent_wait
    ON workflow_runs (parent_run_id, parent_wait)
  ;

-- 159 LiveRunForkIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_live_run_fork_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.forkedFrom.threadId') END
    )
    WHERE deleted_at IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.forkedFrom.type') END) = 'run'
  ;

-- 160 ProjectSettledThreadsIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_project_settled_idx
    ON orchestration_v2_projection_threads(
      project_id,
      deleted_at,
      archived_at,
      thread_id,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.relationshipToParent') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.sideChat') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.environmentId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.threadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledOverride') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END
    )
  ;

-- 161 TimelineHistoryReadIndexes
CREATE TABLE orchestration_v2_projection_turn_item_ordinal_buckets (
      thread_id TEXT NOT NULL,
      level INTEGER NOT NULL,
      bucket INTEGER NOT NULL,
      item_count INTEGER NOT NULL,
      PRIMARY KEY (thread_id, level, bucket)
    ) WITHOUT ROWID
  ;
INSERT INTO orchestration_v2_projection_turn_item_ordinal_buckets (
      thread_id, level, bucket, item_count
    )
    SELECT thread_id, 2, ordinal >> 10, COUNT(*)
    FROM orchestration_v2_projection_turn_items
    GROUP BY thread_id, ordinal >> 10
  ;
INSERT INTO orchestration_v2_projection_turn_item_ordinal_buckets (
      thread_id, level, bucket, item_count
    )
    SELECT thread_id, 1, bucket >> 16, SUM(item_count)
    FROM orchestration_v2_projection_turn_item_ordinal_buckets
    WHERE level = 2
    GROUP BY thread_id, bucket >> 16
  ;
CREATE TRIGGER orchestration_v2_turn_item_ordinal_buckets_insert
    AFTER INSERT ON orchestration_v2_projection_turn_items
    BEGIN
      INSERT INTO orchestration_v2_projection_turn_item_ordinal_buckets (
        thread_id, level, bucket, item_count
      )
      VALUES
        (new.thread_id, 1, new.ordinal >> 26, 1),
        (new.thread_id, 2, new.ordinal >> 10, 1)
      ON CONFLICT (thread_id, level, bucket) DO UPDATE SET item_count = item_count + 1;
    END
  ;
CREATE TRIGGER orchestration_v2_turn_item_ordinal_buckets_update
    AFTER UPDATE OF thread_id, ordinal ON orchestration_v2_projection_turn_items
    WHEN old.thread_id IS NOT new.thread_id OR old.ordinal IS NOT new.ordinal
    BEGIN
      UPDATE orchestration_v2_projection_turn_item_ordinal_buckets
      SET item_count = item_count - 1
      WHERE thread_id = old.thread_id AND level = 1 AND bucket = old.ordinal >> 26;
      DELETE FROM orchestration_v2_projection_turn_item_ordinal_buckets
      WHERE thread_id = old.thread_id AND level = 1 AND bucket = old.ordinal >> 26 AND item_count <= 0;
      UPDATE orchestration_v2_projection_turn_item_ordinal_buckets
      SET item_count = item_count - 1
      WHERE thread_id = old.thread_id AND level = 2 AND bucket = old.ordinal >> 10;
      DELETE FROM orchestration_v2_projection_turn_item_ordinal_buckets
      WHERE thread_id = old.thread_id AND level = 2 AND bucket = old.ordinal >> 10 AND item_count <= 0;
      INSERT INTO orchestration_v2_projection_turn_item_ordinal_buckets (
        thread_id, level, bucket, item_count
      )
      VALUES
        (new.thread_id, 1, new.ordinal >> 26, 1),
        (new.thread_id, 2, new.ordinal >> 10, 1)
      ON CONFLICT (thread_id, level, bucket) DO UPDATE SET item_count = item_count + 1;
    END
  ;
CREATE TRIGGER orchestration_v2_turn_item_ordinal_buckets_delete
    AFTER DELETE ON orchestration_v2_projection_turn_items
    BEGIN
      UPDATE orchestration_v2_projection_turn_item_ordinal_buckets
      SET item_count = item_count - 1
      WHERE thread_id = old.thread_id AND level = 1 AND bucket = old.ordinal >> 26;
      DELETE FROM orchestration_v2_projection_turn_item_ordinal_buckets
      WHERE thread_id = old.thread_id AND level = 1 AND bucket = old.ordinal >> 26 AND item_count <= 0;
      UPDATE orchestration_v2_projection_turn_item_ordinal_buckets
      SET item_count = item_count - 1
      WHERE thread_id = old.thread_id AND level = 2 AND bucket = old.ordinal >> 10;
      DELETE FROM orchestration_v2_projection_turn_item_ordinal_buckets
      WHERE thread_id = old.thread_id AND level = 2 AND bucket = old.ordinal >> 10 AND item_count <= 0;
    END
  ;
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_run_attempts_root_latest_idx
    ON orchestration_v2_projection_run_attempts(
      run_id, root_node_id, attempt_ordinal DESC, attempt_id, status
    )
  ;

-- 162 LegacyCommandReceiptsIndex
CREATE INDEX IF NOT EXISTS orchestration_command_receipts_legacy_thread_idx
    ON orchestration_command_receipts(command_type)
    WHERE command_type = 'legacy'
      AND aggregate_kind = 'thread'
  ;

-- 163 ThreadMessageCjkSearch (and code in server/src/store/steps.blood)
ALTER TABLE orchestration_v2_projection_messages ADD COLUMN cjk_bigrams TEXT;
CREATE VIRTUAL TABLE orchestration_v2_message_cjk_search USING fts5(
      text,
      content = '',
      contentless_delete = 1,
      tokenize = 'unicode61'
    )
  ;
DROP TRIGGER IF EXISTS orchestration_v2_message_cjk_search_insert;
DROP TRIGGER IF EXISTS orchestration_v2_message_cjk_search_update;
DROP TRIGGER IF EXISTS orchestration_v2_message_cjk_search_delete;
DROP TRIGGER IF EXISTS orchestration_v2_message_cjk_search_thread_exclude;
DROP TRIGGER IF EXISTS orchestration_v2_message_cjk_search_thread_include;
CREATE TRIGGER orchestration_v2_message_cjk_search_insert
      AFTER INSERT ON orchestration_v2_projection_messages
      WHEN new.cjk_bigrams IS NOT NULL AND 
  
  new.streaming = 0
  AND json_valid(new.payload_json)
  AND (
    new.role = 'assistant'
    OR (
      new.role = 'user'
      AND COALESCE(json_extract(new.payload_json, '$.createdBy'), 'user') = 'user'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_threads AS excluded_threads
    WHERE excluded_threads.thread_id = new.thread_id
      AND (
  excluded_threads.deleted_at IS NOT NULL
  OR excluded_threads.archived_at IS NOT NULL
  OR (
    json_valid(excluded_threads.payload_json) IS 1
    AND (
      json_extract(excluded_threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(excluded_threads.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(excluded_threads.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(excluded_threads.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(excluded_threads.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
  )

  AND 
  CASE
    WHEN NOT json_valid(new.payload_json) THEN NULL
    WHEN substr(json_extract(new.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
      THEN ltrim(substr(json_extract(new.payload_json, '$.text'), 12), '	
                  　﻿')
    ELSE json_extract(new.payload_json, '$.text')
  END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'


      BEGIN
        INSERT INTO orchestration_v2_message_cjk_search (rowid, text)
        VALUES (new.rowid, new.cjk_bigrams);
      END
    ;
CREATE TRIGGER orchestration_v2_message_cjk_search_update
      AFTER UPDATE ON orchestration_v2_projection_messages
      WHEN (old.cjk_bigrams IS NOT NULL OR new.cjk_bigrams IS NOT NULL)
        AND (
          old.cjk_bigrams IS NOT new.cjk_bigrams
          OR old.streaming IS NOT new.streaming
          OR old.role IS NOT new.role
          OR NOT (json_valid(old.payload_json) AND json_valid(new.payload_json))
          OR json_extract(old.payload_json, '$.createdBy')
            IS NOT json_extract(new.payload_json, '$.createdBy')
        )
      BEGIN
        DELETE FROM orchestration_v2_message_cjk_search
        WHERE rowid = old.rowid AND old.cjk_bigrams IS NOT NULL;
        INSERT INTO orchestration_v2_message_cjk_search (rowid, text)
        SELECT new.rowid, new.cjk_bigrams
        WHERE new.cjk_bigrams IS NOT NULL AND 
  
  new.streaming = 0
  AND json_valid(new.payload_json)
  AND (
    new.role = 'assistant'
    OR (
      new.role = 'user'
      AND COALESCE(json_extract(new.payload_json, '$.createdBy'), 'user') = 'user'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_threads AS excluded_threads
    WHERE excluded_threads.thread_id = new.thread_id
      AND (
  excluded_threads.deleted_at IS NOT NULL
  OR excluded_threads.archived_at IS NOT NULL
  OR (
    json_valid(excluded_threads.payload_json) IS 1
    AND (
      json_extract(excluded_threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(excluded_threads.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(excluded_threads.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(excluded_threads.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(excluded_threads.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
  )

  AND 
  CASE
    WHEN NOT json_valid(new.payload_json) THEN NULL
    WHEN substr(json_extract(new.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
      THEN ltrim(substr(json_extract(new.payload_json, '$.text'), 12), '	
                  　﻿')
    ELSE json_extract(new.payload_json, '$.text')
  END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'

;
      END
    ;
CREATE TRIGGER orchestration_v2_message_cjk_search_delete
      AFTER DELETE ON orchestration_v2_projection_messages
      WHEN old.cjk_bigrams IS NOT NULL
      BEGIN
        DELETE FROM orchestration_v2_message_cjk_search WHERE rowid = old.rowid;
      END
    ;
CREATE TRIGGER orchestration_v2_message_cjk_search_thread_exclude
      AFTER UPDATE OF deleted_at, archived_at, payload_json ON orchestration_v2_projection_threads
      WHEN NOT (
  old.deleted_at IS NOT NULL
  OR old.archived_at IS NOT NULL
  OR (
    json_valid(old.payload_json) IS 1
    AND (
      json_extract(old.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(old.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(old.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(old.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(old.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
        AND (
  new.deleted_at IS NOT NULL
  OR new.archived_at IS NOT NULL
  OR (
    json_valid(new.payload_json) IS 1
    AND (
      json_extract(new.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(new.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(new.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(new.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(new.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
      BEGIN
        DELETE FROM orchestration_v2_message_cjk_search
        WHERE rowid IN (
          SELECT messages.rowid
          FROM orchestration_v2_projection_messages AS messages
          WHERE messages.thread_id = new.thread_id
            AND messages.cjk_bigrams IS NOT NULL
        );
      END
    ;
CREATE TRIGGER orchestration_v2_message_cjk_search_thread_include
      AFTER UPDATE OF deleted_at, archived_at, payload_json ON orchestration_v2_projection_threads
      WHEN (
  old.deleted_at IS NOT NULL
  OR old.archived_at IS NOT NULL
  OR (
    json_valid(old.payload_json) IS 1
    AND (
      json_extract(old.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(old.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(old.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(old.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(old.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
        AND NOT (
  new.deleted_at IS NOT NULL
  OR new.archived_at IS NOT NULL
  OR (
    json_valid(new.payload_json) IS 1
    AND (
      json_extract(new.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(new.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(new.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(new.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(new.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
      BEGIN
        DELETE FROM orchestration_v2_message_cjk_search
        WHERE rowid IN (
          SELECT messages.rowid
          FROM orchestration_v2_projection_messages AS messages
          WHERE messages.thread_id = new.thread_id
            AND messages.cjk_bigrams IS NOT NULL
        );
        INSERT INTO orchestration_v2_message_cjk_search (rowid, text)
        SELECT messages.rowid, messages.cjk_bigrams
        FROM orchestration_v2_projection_messages AS messages
        WHERE messages.thread_id = new.thread_id
          AND messages.cjk_bigrams IS NOT NULL
          AND 
  
  messages.streaming = 0
  AND json_valid(messages.payload_json)
  AND (
    messages.role = 'assistant'
    OR (
      messages.role = 'user'
      AND COALESCE(json_extract(messages.payload_json, '$.createdBy'), 'user') = 'user'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_threads AS excluded_threads
    WHERE excluded_threads.thread_id = messages.thread_id
      AND (
  excluded_threads.deleted_at IS NOT NULL
  OR excluded_threads.archived_at IS NOT NULL
  OR (
    json_valid(excluded_threads.payload_json) IS 1
    AND (
      json_extract(excluded_threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(excluded_threads.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(excluded_threads.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(excluded_threads.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(excluded_threads.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
  )

  AND 
  CASE
    WHEN NOT json_valid(messages.payload_json) THEN NULL
    WHEN substr(json_extract(messages.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
      THEN ltrim(substr(json_extract(messages.payload_json, '$.text'), 12), '	
                  　﻿')
    ELSE json_extract(messages.payload_json, '$.text')
  END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'

;
      END
    ;

-- 164 ProviderThreadNativeIdIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_threads_native_id_idx
    ON orchestration_v2_projection_provider_threads(
      driver,
      provider_instance_id,
      CASE
        WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
      END,
      thread_id
    )
    WHERE (
      CASE
        WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
      END
    ) IS NOT NULL
  ;

-- 165 ProviderTurnUsageIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_turns_usage_idx
    ON orchestration_v2_projection_provider_turns(
      provider_thread_id,
      (CASE
        WHEN lower(json_extract(payload_json, '$.tokenUsage.updatedAt')) = 'now' THEN NULL
        ELSE julianday(json_extract(payload_json, '$.tokenUsage.updatedAt'))
      END) DESC,
      ordinal
    )
    WHERE json_extract(payload_json, '$.tokenUsage') IS NOT NULL
  ;

-- 166 PendingMergeBackTransferIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_context_transfers_pending_merge_back_idx
    ON orchestration_v2_projection_context_transfers(source_thread_id, target_thread_id)
    WHERE type = 'merge_back' AND status = 'pending'
  ;

-- 167 RemoteDelegatedTaskIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_subagents_remote_idx
    ON orchestration_v2_projection_subagents((
  json_type(payload_json, '$.result') = 'null'
  OR (
    json_extract(payload_json, '$.status') IN ('cancelled', 'interrupted')
    AND json_type(payload_json, '$.remoteChild.stoppedThere') IS NOT 'true'
  )
  OR json_type(payload_json, '$.remoteChild.stoppedThere') = 'false'
), thread_id)
    WHERE origin = 'app_owned' AND child_thread_id IS NULL
  AND json_valid(payload_json) AND json_type(payload_json, '$.remoteChild') = 'object'
  ;

-- 168 TurnPlanningIndexes
ALTER TABLE orchestration_v2_projection_runs ADD COLUMN model_anchor INTEGER NOT NULL DEFAULT 0;
UPDATE orchestration_v2_projection_runs SET model_anchor = 1 WHERE status = 'completed' AND (CASE WHEN json_valid(payload_json) THEN
    json_extract(payload_json, '$.contextHandoffId') IS NOT NULL OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
      WHERE item.thread_id = orchestration_v2_projection_runs.thread_id
        AND item.type IN ('user_message', 'assistant_message') AND json_valid(item.payload_json)
        AND json_extract(item.payload_json, '$.messageId') = json_extract(orchestration_v2_projection_runs.payload_json, '$.userMessageId')
        AND item.type = 'user_message'
        AND NOT (json_extract(item.payload_json, '$.inputIntent') IS 'queued_turn' AND item.status = 'pending')
        AND json_extract(item.payload_json, '$.messageId') NOT GLOB 'async-answer:*'
        AND (lower(trim(json_extract(item.payload_json, '$.text'), ' 	
                 　﻿')) <> '/compact'
          OR json_array_length(item.payload_json, '$.attachments') > 0)
    ) ELSE 0 END);
CREATE TRIGGER orchestration_v2_run_anchor_insert
      AFTER INSERT ON orchestration_v2_projection_runs WHEN NEW.status = 'completed'
      BEGIN
        UPDATE orchestration_v2_projection_runs SET model_anchor = CASE WHEN json_valid(payload_json) THEN
    json_extract(payload_json, '$.contextHandoffId') IS NOT NULL OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
      WHERE item.thread_id = orchestration_v2_projection_runs.thread_id
        AND item.type IN ('user_message', 'assistant_message') AND json_valid(item.payload_json)
        AND json_extract(item.payload_json, '$.messageId') = json_extract(orchestration_v2_projection_runs.payload_json, '$.userMessageId')
        AND item.type = 'user_message'
        AND NOT (json_extract(item.payload_json, '$.inputIntent') IS 'queued_turn' AND item.status = 'pending')
        AND json_extract(item.payload_json, '$.messageId') NOT GLOB 'async-answer:*'
        AND (lower(trim(json_extract(item.payload_json, '$.text'), ' 	
                 　﻿')) <> '/compact'
          OR json_array_length(item.payload_json, '$.attachments') > 0)
    ) ELSE 0 END WHERE run_id = NEW.run_id;
      END
    ;
CREATE TRIGGER orchestration_v2_run_anchor_update
      AFTER UPDATE OF status, payload_json ON orchestration_v2_projection_runs WHEN NEW.status = 'completed'
      BEGIN
        UPDATE orchestration_v2_projection_runs SET model_anchor = CASE WHEN json_valid(payload_json) THEN
    json_extract(payload_json, '$.contextHandoffId') IS NOT NULL OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
      WHERE item.thread_id = orchestration_v2_projection_runs.thread_id
        AND item.type IN ('user_message', 'assistant_message') AND json_valid(item.payload_json)
        AND json_extract(item.payload_json, '$.messageId') = json_extract(orchestration_v2_projection_runs.payload_json, '$.userMessageId')
        AND item.type = 'user_message'
        AND NOT (json_extract(item.payload_json, '$.inputIntent') IS 'queued_turn' AND item.status = 'pending')
        AND json_extract(item.payload_json, '$.messageId') NOT GLOB 'async-answer:*'
        AND (lower(trim(json_extract(item.payload_json, '$.text'), ' 	
                 　﻿')) <> '/compact'
          OR json_array_length(item.payload_json, '$.attachments') > 0)
    ) ELSE 0 END WHERE run_id = NEW.run_id;
      END
    ;
CREATE TRIGGER orchestration_v2_prompt_anchor_insert
      AFTER INSERT ON orchestration_v2_projection_turn_items
      WHEN NEW.type = 'user_message'
      BEGIN
        UPDATE orchestration_v2_projection_runs SET model_anchor = CASE WHEN json_valid(payload_json) THEN
    json_extract(payload_json, '$.contextHandoffId') IS NOT NULL OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
      WHERE item.thread_id = orchestration_v2_projection_runs.thread_id
        AND item.type IN ('user_message', 'assistant_message') AND json_valid(item.payload_json)
        AND json_extract(item.payload_json, '$.messageId') = json_extract(orchestration_v2_projection_runs.payload_json, '$.userMessageId')
        AND item.type = 'user_message'
        AND NOT (json_extract(item.payload_json, '$.inputIntent') IS 'queued_turn' AND item.status = 'pending')
        AND json_extract(item.payload_json, '$.messageId') NOT GLOB 'async-answer:*'
        AND (lower(trim(json_extract(item.payload_json, '$.text'), ' 	
                 　﻿')) <> '/compact'
          OR json_array_length(item.payload_json, '$.attachments') > 0)
    ) ELSE 0 END
        WHERE run_id IN (NEW.run_id) AND status = 'completed';
      END
    ;
CREATE TRIGGER orchestration_v2_prompt_anchor_update
      AFTER UPDATE ON orchestration_v2_projection_turn_items
      WHEN OLD.type = 'user_message' OR NEW.type = 'user_message'
      BEGIN
        UPDATE orchestration_v2_projection_runs SET model_anchor = CASE WHEN json_valid(payload_json) THEN
    json_extract(payload_json, '$.contextHandoffId') IS NOT NULL OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
      WHERE item.thread_id = orchestration_v2_projection_runs.thread_id
        AND item.type IN ('user_message', 'assistant_message') AND json_valid(item.payload_json)
        AND json_extract(item.payload_json, '$.messageId') = json_extract(orchestration_v2_projection_runs.payload_json, '$.userMessageId')
        AND item.type = 'user_message'
        AND NOT (json_extract(item.payload_json, '$.inputIntent') IS 'queued_turn' AND item.status = 'pending')
        AND json_extract(item.payload_json, '$.messageId') NOT GLOB 'async-answer:*'
        AND (lower(trim(json_extract(item.payload_json, '$.text'), ' 	
                 　﻿')) <> '/compact'
          OR json_array_length(item.payload_json, '$.attachments') > 0)
    ) ELSE 0 END
        WHERE run_id IN (OLD.run_id, NEW.run_id) AND status = 'completed';
      END
    ;
CREATE TRIGGER orchestration_v2_prompt_anchor_delete
      AFTER DELETE ON orchestration_v2_projection_turn_items
      WHEN OLD.type = 'user_message'
      BEGIN
        UPDATE orchestration_v2_projection_runs SET model_anchor = CASE WHEN json_valid(payload_json) THEN
    json_extract(payload_json, '$.contextHandoffId') IS NOT NULL OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
      WHERE item.thread_id = orchestration_v2_projection_runs.thread_id
        AND item.type IN ('user_message', 'assistant_message') AND json_valid(item.payload_json)
        AND json_extract(item.payload_json, '$.messageId') = json_extract(orchestration_v2_projection_runs.payload_json, '$.userMessageId')
        AND item.type = 'user_message'
        AND NOT (json_extract(item.payload_json, '$.inputIntent') IS 'queued_turn' AND item.status = 'pending')
        AND json_extract(item.payload_json, '$.messageId') NOT GLOB 'async-answer:*'
        AND (lower(trim(json_extract(item.payload_json, '$.text'), ' 	
                 　﻿')) <> '/compact'
          OR json_array_length(item.payload_json, '$.attachments') > 0)
    ) ELSE 0 END
        WHERE run_id IN (OLD.run_id) AND status = 'completed';
      END
    ;
CREATE INDEX orchestration_v2_projection_runs_model_anchor_idx
    ON orchestration_v2_projection_runs(thread_id, (completed_at IS NULL), completed_at, ordinal)
    WHERE status = 'completed' AND model_anchor = 1
  ;
CREATE INDEX orchestration_v2_projection_runs_started_idx
    ON orchestration_v2_projection_runs(thread_id, json_extract(payload_json, '$.startedAt'), ordinal)
    WHERE status = 'completed' AND json_valid(payload_json)
  ;
CREATE INDEX orchestration_v2_projection_runs_turn_start_idx
    ON orchestration_v2_projection_runs(thread_id, ordinal)
    WHERE status <> 'completed' OR (json_valid(payload_json) AND (
      json_extract(payload_json, '$.freshContext') = 1
      OR json_extract(payload_json, '$.restartCancelledBackgroundWork') IS NOT NULL
      OR json_extract(payload_json, '$.delegatedCompletion.disposition') = 'stopped'
      OR json_extract(payload_json, '$.delegatedCompletion.reopenedAfterStop') = 1
    ))
  ;

-- 169 LiveWindowReadIndexes
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_run_attempts_live_idx
    ON orchestration_v2_projection_run_attempts(thread_id, root_node_id)
    WHERE status IN ('pending','starting','running','waiting')
  ;
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_turns_live_idx
    ON orchestration_v2_projection_provider_turns(thread_id, node_id)
    WHERE status IN ('starting','running','waiting')
  ;
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_turns_node_idx
    ON orchestration_v2_projection_provider_turns(node_id)
  ;
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_live_idx
    ON orchestration_v2_projection_checkpoints(thread_id)
    WHERE status IN ('pending','capturing')
  ;
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_baseline_idx
    ON orchestration_v2_projection_checkpoints(thread_id)
    WHERE run_id IS NULL AND ordinal_within_scope = 0 AND status = 'ready'
  ;
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_latest_ready_idx
    ON orchestration_v2_projection_checkpoints(thread_id, app_run_ordinal)
    WHERE status = 'ready' AND app_run_ordinal IS NOT NULL
  ;
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_run_idx
    ON orchestration_v2_projection_checkpoints(run_id)
  ;
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_node_idx
    ON orchestration_v2_projection_checkpoints(node_id)
  ;

-- 170 TaskFolderBaseBranch
ALTER TABLE task_folders ADD COLUMN base_branch TEXT;

-- 171 DeletedThreadWorktreeIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_deleted_worktree_idx
    ON orchestration_v2_projection_threads(project_id)
    WHERE deleted_at IS NOT NULL
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END IS NOT NULL
  ;

-- 172 PullRequestWatchCandidateIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_pull_request_watch_idx
    ON orchestration_v2_projection_threads(thread_id)
    WHERE deleted_at IS NULL AND archived_at IS NULL
  AND (instr(payload_json, '"watch"') > 0 OR instr(payload_json, char(92) || 'u00') > 0)
  ;

-- 173 RemoteResultIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_subagents_remote_result_idx
    ON orchestration_v2_projection_subagents(
      thread_id,
      json_extract(payload_json, '$.remoteResultRunId'),
      json_extract(payload_json, '$.completionDelivery.sharedRemoteResult')
    )
    WHERE json_valid(payload_json) AND json_extract(payload_json, '$.remoteResultRunId') IS NOT NULL
  ;

-- 174 DeletedThreadIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_deleted_idx
    ON orchestration_v2_projection_threads(thread_id)
    WHERE deleted_at IS NOT NULL
  ;

-- 175 RunProviderInstanceIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_thread_instance_idx
    ON orchestration_v2_projection_runs(thread_id, provider_instance_id)
  ;

-- 176 WorkflowStepThreadIndexes
DROP INDEX IF EXISTS orchestration_v2_projection_threads_active_shell_idx;
CREATE INDEX orchestration_v2_projection_threads_active_shell_idx
    ON orchestration_v2_projection_threads(
      updated_at,
      thread_id,
      project_id,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.relationshipToParent') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.parentThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.sideChat') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.workflowStep') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.environmentId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.threadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.title') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledOverride') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.pinnedAt') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.pinOrderKey') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.snoozedUntil') END,
      CASE WHEN json_valid(payload_json) THEN json_type(payload_json, '$.pullRequests[0]') END
    )
    WHERE deleted_at IS NULL AND archived_at IS NULL
  ;
DROP INDEX IF EXISTS orchestration_v2_projection_threads_project_settled_idx;
CREATE INDEX orchestration_v2_projection_threads_project_settled_idx
    ON orchestration_v2_projection_threads(
      project_id,
      deleted_at,
      archived_at,
      thread_id,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.relationshipToParent') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.sideChat') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.workflowStep') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.environmentId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.threadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledOverride') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END
    )
  ;

-- 177 ProviderAutoUpdateReleases
CREATE TABLE provider_auto_update_releases (
      installation TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      install_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL
    )
  ;

-- 178 ScheduledTaskCreatedFrom
ALTER TABLE scheduled_tasks ADD COLUMN created_from_json TEXT;

-- 179 ContextHandoffWindowIndex
CREATE INDEX IF NOT EXISTS orchestration_v2_projection_context_handoffs_window_idx
    ON orchestration_v2_projection_context_handoffs(
      thread_id,
      status,
      context_handoff_id,
      CASE WHEN json_valid(payload_json) THEN json_replace(
        json_remove(payload_json, '$.history', '$.delivery.omittedItemIds', '$.delivery.runId'),
        '$.summaryText', '', '$.delivery.itemIds', json('[]')
      ) END
    )
  ;

-- 180 ScopedMessageSearchThreadTriggers
DROP TRIGGER IF EXISTS orchestration_v2_message_search_insert;
DROP TRIGGER IF EXISTS orchestration_v2_message_search_update;
DROP TRIGGER IF EXISTS orchestration_v2_message_search_delete;
DROP TRIGGER IF EXISTS orchestration_v2_message_search_thread_exclude;
DROP TRIGGER IF EXISTS orchestration_v2_message_search_thread_include;
CREATE TRIGGER orchestration_v2_message_search_insert
      AFTER INSERT ON orchestration_v2_projection_messages
      WHEN 
  
  new.streaming = 0
  AND json_valid(new.payload_json)
  AND (
    new.role = 'assistant'
    OR (
      new.role = 'user'
      AND COALESCE(json_extract(new.payload_json, '$.createdBy'), 'user') = 'user'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_threads AS excluded_threads
    WHERE excluded_threads.thread_id = new.thread_id
      AND (
  excluded_threads.deleted_at IS NOT NULL
  OR excluded_threads.archived_at IS NOT NULL
  OR (
    json_valid(excluded_threads.payload_json) IS 1
    AND (
      json_extract(excluded_threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(excluded_threads.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(excluded_threads.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(excluded_threads.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(excluded_threads.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
  )

  AND 
  CASE
    WHEN NOT json_valid(new.payload_json) THEN NULL
    WHEN substr(json_extract(new.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
      THEN ltrim(substr(json_extract(new.payload_json, '$.text'), 12), '	
                  　﻿')
    ELSE json_extract(new.payload_json, '$.text')
  END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'


      BEGIN
        INSERT INTO orchestration_v2_message_search (rowid, text)
        SELECT new.rowid, replace(replace(COALESCE(new.search_text, json_extract(new.payload_json, '$.text')), '’', ''''), '‘', '''')
        WHERE json_extract(new.payload_json, '$.text') IS NOT NULL;
      END
    ;
CREATE TRIGGER orchestration_v2_message_search_update
      AFTER UPDATE ON orchestration_v2_projection_messages
      WHEN (old.streaming = 0 OR new.streaming = 0)
        AND (
          old.streaming IS NOT new.streaming
          OR old.role IS NOT new.role
          OR NOT (json_valid(old.payload_json) AND json_valid(new.payload_json))
          OR replace(replace(COALESCE(old.search_text, json_extract(old.payload_json, '$.text')), '’', ''''), '‘', '''') IS NOT replace(replace(COALESCE(new.search_text, json_extract(new.payload_json, '$.text')), '’', ''''), '‘', '''')
          OR json_extract(old.payload_json, '$.createdBy')
            IS NOT json_extract(new.payload_json, '$.createdBy')
        )
      BEGIN
        DELETE FROM orchestration_v2_message_search WHERE rowid = old.rowid AND old.streaming = 0;
        INSERT INTO orchestration_v2_message_search (rowid, text)
        SELECT new.rowid, replace(replace(COALESCE(new.search_text, json_extract(new.payload_json, '$.text')), '’', ''''), '‘', '''')
        WHERE 
  
  new.streaming = 0
  AND json_valid(new.payload_json)
  AND (
    new.role = 'assistant'
    OR (
      new.role = 'user'
      AND COALESCE(json_extract(new.payload_json, '$.createdBy'), 'user') = 'user'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_threads AS excluded_threads
    WHERE excluded_threads.thread_id = new.thread_id
      AND (
  excluded_threads.deleted_at IS NOT NULL
  OR excluded_threads.archived_at IS NOT NULL
  OR (
    json_valid(excluded_threads.payload_json) IS 1
    AND (
      json_extract(excluded_threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(excluded_threads.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(excluded_threads.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(excluded_threads.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(excluded_threads.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
  )

  AND 
  CASE
    WHEN NOT json_valid(new.payload_json) THEN NULL
    WHEN substr(json_extract(new.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
      THEN ltrim(substr(json_extract(new.payload_json, '$.text'), 12), '	
                  　﻿')
    ELSE json_extract(new.payload_json, '$.text')
  END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'


          AND json_extract(new.payload_json, '$.text') IS NOT NULL;
      END
    ;
CREATE TRIGGER orchestration_v2_message_search_delete
      AFTER DELETE ON orchestration_v2_projection_messages
      WHEN old.streaming = 0
      BEGIN
        DELETE FROM orchestration_v2_message_search WHERE rowid = old.rowid;
      END
    ;
CREATE TRIGGER orchestration_v2_message_search_thread_exclude
      AFTER UPDATE OF deleted_at, archived_at, payload_json ON orchestration_v2_projection_threads
      WHEN NOT (
  old.deleted_at IS NOT NULL
  OR old.archived_at IS NOT NULL
  OR (
    json_valid(old.payload_json) IS 1
    AND (
      json_extract(old.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(old.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(old.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(old.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(old.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
        AND (
  new.deleted_at IS NOT NULL
  OR new.archived_at IS NOT NULL
  OR (
    json_valid(new.payload_json) IS 1
    AND (
      json_extract(new.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(new.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(new.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(new.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(new.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
      BEGIN
        DELETE FROM orchestration_v2_message_search
        WHERE rowid IN (
          SELECT messages.rowid
          FROM orchestration_v2_projection_messages AS messages
          WHERE messages.thread_id = new.thread_id
            AND messages.streaming = 0
        );
      END
    ;
CREATE TRIGGER orchestration_v2_message_search_thread_include
      AFTER UPDATE OF deleted_at, archived_at, payload_json ON orchestration_v2_projection_threads
      WHEN (
  old.deleted_at IS NOT NULL
  OR old.archived_at IS NOT NULL
  OR (
    json_valid(old.payload_json) IS 1
    AND (
      json_extract(old.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(old.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(old.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(old.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(old.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
        AND NOT (
  new.deleted_at IS NOT NULL
  OR new.archived_at IS NOT NULL
  OR (
    json_valid(new.payload_json) IS 1
    AND (
      json_extract(new.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(new.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(new.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(new.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(new.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
      BEGIN
        DELETE FROM orchestration_v2_message_search
        WHERE rowid IN (
          SELECT messages.rowid
          FROM orchestration_v2_projection_messages AS messages
          WHERE messages.thread_id = new.thread_id
            AND messages.streaming = 0
        );
        INSERT INTO orchestration_v2_message_search (rowid, text)
        SELECT messages.rowid, replace(replace(COALESCE(messages.search_text, json_extract(messages.payload_json, '$.text')), '’', ''''), '‘', '''')
        FROM orchestration_v2_projection_messages AS messages
        WHERE messages.thread_id = new.thread_id
          AND 
  
  messages.streaming = 0
  AND json_valid(messages.payload_json)
  AND (
    messages.role = 'assistant'
    OR (
      messages.role = 'user'
      AND COALESCE(json_extract(messages.payload_json, '$.createdBy'), 'user') = 'user'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_threads AS excluded_threads
    WHERE excluded_threads.thread_id = messages.thread_id
      AND (
  excluded_threads.deleted_at IS NOT NULL
  OR excluded_threads.archived_at IS NOT NULL
  OR (
    json_valid(excluded_threads.payload_json) IS 1
    AND (
      json_extract(excluded_threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(excluded_threads.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(excluded_threads.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(excluded_threads.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(excluded_threads.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
  )

  AND 
  CASE
    WHEN NOT json_valid(messages.payload_json) THEN NULL
    WHEN substr(json_extract(messages.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
      THEN ltrim(substr(json_extract(messages.payload_json, '$.text'), 12), '	
                  　﻿')
    ELSE json_extract(messages.payload_json, '$.text')
  END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'


          AND json_extract(messages.payload_json, '$.text') IS NOT NULL;
      END
    ;
DROP TRIGGER IF EXISTS orchestration_v2_message_cjk_search_insert;
DROP TRIGGER IF EXISTS orchestration_v2_message_cjk_search_update;
DROP TRIGGER IF EXISTS orchestration_v2_message_cjk_search_delete;
DROP TRIGGER IF EXISTS orchestration_v2_message_cjk_search_thread_exclude;
DROP TRIGGER IF EXISTS orchestration_v2_message_cjk_search_thread_include;
CREATE TRIGGER orchestration_v2_message_cjk_search_insert
      AFTER INSERT ON orchestration_v2_projection_messages
      WHEN new.cjk_bigrams IS NOT NULL AND 
  
  new.streaming = 0
  AND json_valid(new.payload_json)
  AND (
    new.role = 'assistant'
    OR (
      new.role = 'user'
      AND COALESCE(json_extract(new.payload_json, '$.createdBy'), 'user') = 'user'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_threads AS excluded_threads
    WHERE excluded_threads.thread_id = new.thread_id
      AND (
  excluded_threads.deleted_at IS NOT NULL
  OR excluded_threads.archived_at IS NOT NULL
  OR (
    json_valid(excluded_threads.payload_json) IS 1
    AND (
      json_extract(excluded_threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(excluded_threads.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(excluded_threads.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(excluded_threads.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(excluded_threads.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
  )

  AND 
  CASE
    WHEN NOT json_valid(new.payload_json) THEN NULL
    WHEN substr(json_extract(new.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
      THEN ltrim(substr(json_extract(new.payload_json, '$.text'), 12), '	
                  　﻿')
    ELSE json_extract(new.payload_json, '$.text')
  END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'


      BEGIN
        INSERT INTO orchestration_v2_message_cjk_search (rowid, text)
        VALUES (new.rowid, new.cjk_bigrams);
      END
    ;
CREATE TRIGGER orchestration_v2_message_cjk_search_update
      AFTER UPDATE ON orchestration_v2_projection_messages
      WHEN (old.cjk_bigrams IS NOT NULL OR new.cjk_bigrams IS NOT NULL)
        AND (
          old.cjk_bigrams IS NOT new.cjk_bigrams
          OR old.streaming IS NOT new.streaming
          OR old.role IS NOT new.role
          OR NOT (json_valid(old.payload_json) AND json_valid(new.payload_json))
          OR json_extract(old.payload_json, '$.createdBy')
            IS NOT json_extract(new.payload_json, '$.createdBy')
        )
      BEGIN
        DELETE FROM orchestration_v2_message_cjk_search
        WHERE rowid = old.rowid AND old.cjk_bigrams IS NOT NULL;
        INSERT INTO orchestration_v2_message_cjk_search (rowid, text)
        SELECT new.rowid, new.cjk_bigrams
        WHERE new.cjk_bigrams IS NOT NULL AND 
  
  new.streaming = 0
  AND json_valid(new.payload_json)
  AND (
    new.role = 'assistant'
    OR (
      new.role = 'user'
      AND COALESCE(json_extract(new.payload_json, '$.createdBy'), 'user') = 'user'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_threads AS excluded_threads
    WHERE excluded_threads.thread_id = new.thread_id
      AND (
  excluded_threads.deleted_at IS NOT NULL
  OR excluded_threads.archived_at IS NOT NULL
  OR (
    json_valid(excluded_threads.payload_json) IS 1
    AND (
      json_extract(excluded_threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(excluded_threads.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(excluded_threads.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(excluded_threads.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(excluded_threads.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
  )

  AND 
  CASE
    WHEN NOT json_valid(new.payload_json) THEN NULL
    WHEN substr(json_extract(new.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
      THEN ltrim(substr(json_extract(new.payload_json, '$.text'), 12), '	
                  　﻿')
    ELSE json_extract(new.payload_json, '$.text')
  END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'

;
      END
    ;
CREATE TRIGGER orchestration_v2_message_cjk_search_delete
      AFTER DELETE ON orchestration_v2_projection_messages
      WHEN old.cjk_bigrams IS NOT NULL
      BEGIN
        DELETE FROM orchestration_v2_message_cjk_search WHERE rowid = old.rowid;
      END
    ;
CREATE TRIGGER orchestration_v2_message_cjk_search_thread_exclude
      AFTER UPDATE OF deleted_at, archived_at, payload_json ON orchestration_v2_projection_threads
      WHEN NOT (
  old.deleted_at IS NOT NULL
  OR old.archived_at IS NOT NULL
  OR (
    json_valid(old.payload_json) IS 1
    AND (
      json_extract(old.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(old.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(old.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(old.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(old.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
        AND (
  new.deleted_at IS NOT NULL
  OR new.archived_at IS NOT NULL
  OR (
    json_valid(new.payload_json) IS 1
    AND (
      json_extract(new.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(new.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(new.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(new.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(new.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
      BEGIN
        DELETE FROM orchestration_v2_message_cjk_search
        WHERE rowid IN (
          SELECT messages.rowid
          FROM orchestration_v2_projection_messages AS messages
          WHERE messages.thread_id = new.thread_id
            AND messages.cjk_bigrams IS NOT NULL
        );
      END
    ;
CREATE TRIGGER orchestration_v2_message_cjk_search_thread_include
      AFTER UPDATE OF deleted_at, archived_at, payload_json ON orchestration_v2_projection_threads
      WHEN (
  old.deleted_at IS NOT NULL
  OR old.archived_at IS NOT NULL
  OR (
    json_valid(old.payload_json) IS 1
    AND (
      json_extract(old.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(old.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(old.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(old.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(old.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
        AND NOT (
  new.deleted_at IS NOT NULL
  OR new.archived_at IS NOT NULL
  OR (
    json_valid(new.payload_json) IS 1
    AND (
      json_extract(new.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(new.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(new.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(new.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(new.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
      BEGIN
        DELETE FROM orchestration_v2_message_cjk_search
        WHERE rowid IN (
          SELECT messages.rowid
          FROM orchestration_v2_projection_messages AS messages
          WHERE messages.thread_id = new.thread_id
            AND messages.cjk_bigrams IS NOT NULL
        );
        INSERT INTO orchestration_v2_message_cjk_search (rowid, text)
        SELECT messages.rowid, messages.cjk_bigrams
        FROM orchestration_v2_projection_messages AS messages
        WHERE messages.thread_id = new.thread_id
          AND messages.cjk_bigrams IS NOT NULL
          AND 
  
  messages.streaming = 0
  AND json_valid(messages.payload_json)
  AND (
    messages.role = 'assistant'
    OR (
      messages.role = 'user'
      AND COALESCE(json_extract(messages.payload_json, '$.createdBy'), 'user') = 'user'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_threads AS excluded_threads
    WHERE excluded_threads.thread_id = messages.thread_id
      AND (
  excluded_threads.deleted_at IS NOT NULL
  OR excluded_threads.archived_at IS NOT NULL
  OR (
    json_valid(excluded_threads.payload_json) IS 1
    AND (
      json_extract(excluded_threads.payload_json, '$.lineage.relationshipToParent') IS 'subagent'
      OR json_extract(excluded_threads.payload_json, '$.lineage.sideChat') IS 1
      OR json_extract(excluded_threads.payload_json, '$.lineage.workflowStep') IS 1
      OR json_type(excluded_threads.payload_json, '$.delegatedFrom') IS 'object'
      OR json_extract(excluded_threads.payload_json, '$.handoff.state') IS 'departed'
    )
  )
)
  )

  AND 
  CASE
    WHEN NOT json_valid(messages.payload_json) THEN NULL
    WHEN substr(json_extract(messages.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
      THEN ltrim(substr(json_extract(messages.payload_json, '$.text'), 12), '	
                  　﻿')
    ELSE json_extract(messages.payload_json, '$.text')
  END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'

;
      END
    ;

-- 181 RefreshEscapeSearchText (and code in server/src/store/steps.blood)

