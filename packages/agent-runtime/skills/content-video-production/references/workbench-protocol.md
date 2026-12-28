# 视频工作台 MCP 操作协议速查

- `company_video_plan`: `{ script, title?, format?: 'portrait'|'landscape', sourceMode?: 'library'|'text', campaignId? }`
- `company_video_workbench_read`: `{ projectId, speechModels?: true, speechUsage?: true, speechEstimate?: { modelId, text?, durationMs? }, waveform?: { key, range?: { startMs, endMs } }, selection?: { fromFrame, toFrame }, subtitleFormat?: 'srt' }`
- `company_video_workbench_search`: `{ query?, kind?: 'image'|'video'|'audio', limit? }`
- `company_video_workbench_preview`: `{ projectId, expectedRevision, patch }`
- `company_video_workbench_edit`: `{ projectId, expectedRevision, patch?, previewId?, label? }`
- `company_video_workbench_undo`: `{ projectId, expectedRevision, direction?: 'undo'|'redo' }`
- `company_video_prepare`: `{ projectId, operation: 'shot_image'|'shot_video'|'batch_missing'|'voice'|'dialogue'|'dubbing'|'transcribe'|'render', ... }`

## 关键护栏
1. 修订冲突（HTTP 409）时必须重新 `workbench_read`，不得强行覆盖同事剪辑。
2. 禁止把分镜描述当作已看过的视频画面。
3. 禁止把云端预留费用（`heldMicroUsd`）误报为已扣实付金额。
4. 若其他角色（非 `role_a04`）请求视频操作，请交由 A04 创意与内容（`role_a04`）处理。
