'use strict';
importScripts('reconnect_supervisor.js'); // registers onInstalled re-injection synchronously at worker start
importScripts('coordinate_quality.js');
importScripts('checkpoint_ledger_core.js');
importScripts('job_liveness.js');
importScripts('background.js');
importScripts('feature3_refresh_patch.js');
importScripts('center_license_reader_patch.js');
importScripts('closure_action_patch.js');
importScripts('feature5_baseline_reader_patch.js');
importScripts('collector_settings_runtime_patch.js');
importScripts('smart_collector_runtime.js');
importScripts('feature5_full_collector_patch.js');
importScripts('feature6_api_first_patch.js');
importScripts('feature56_db_truth_patch.js');
importScripts('feature56_recovery_patch.js');
importScripts('feature7_sync_patch.js');
importScripts('feature8_encroachment_patch.js');
importScripts('feature9_accidents_patch.js');
importScripts('processing_deadline_recovery_patch.js');
// vNext (0.27.0): unified engine running in the service worker
importScripts('vnext/vnext_source_registry.js');
importScripts('vnext/vnext_metrics.js');
importScripts('vnext/vnext_checkpoint_store.js');
importScripts('vnext/vnext_auth_manager.js');
importScripts('vnext/vnext_fetch_engine.js');
importScripts('vnext/vnext_detail_engine.js');
importScripts('vnext/vnext_classification_engine.js');
importScripts('vnext/vnext_classifier_adapter.js');
importScripts('vnext/vnext_persistence_engine.js');
importScripts('vnext/vnext_journal.js');
importScripts('vnext/vnext_job_manager.js');
importScripts('vnext/vnext_f3.js');
importScripts('vnext/vnext_f7.js');
importScripts('vnext/vnext_unblocking_all.js');importScripts('vnext/vnext_restrictions.js');importScripts('vnext/vnext_permit_requests.js');importScripts('vnext/vnext_enc_direct.js');
importScripts('vnext/vnext_runtime.js');
// 0.27.77: direct Center login from phone/tablet (ID+password+OTP, Nafath)
importScripts('center_login_patch.js');
