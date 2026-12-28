import {
  DomainError,
  type EnterprisePermission,
  type MembershipRole,
} from '@dofwd-company/contracts';
import { campaignAssets, memberWorkspaceFiles, videoProjects, type AppDatabase } from '@dofwd-company/db';
import { and, eq } from 'drizzle-orm';

export interface VideoActor {
  enterpriseId: string;
  userId: string;
  role: MembershipRole;
  permissions: EnterprisePermission[];
}

export function canWriteVideo(actor: VideoActor): boolean {
  if (actor.role === 'owner' || actor.role === 'admin') return true;
  return (
    actor.permissions.includes('campaign:create') ||
    actor.permissions.includes('product:edit') ||
    actor.permissions.includes('channels:manage')
  );
}

export function assertCanWriteVideo(actor: VideoActor, operation: string): void {
  if (!canWriteVideo(actor)) {
    throw new DomainError('FORBIDDEN', '当前账号缺少视频创作与编辑权限（需 campaign:create）', {
      operation,
    });
  }
}

export function assertProjectVisible(
  actor: VideoActor,
  project: { enterpriseId: string; visibility: string; createdByUserId: string },
  operation: string,
): void {
  if (project.enterpriseId !== actor.enterpriseId) {
    throw new DomainError('NOT_FOUND', '视频项目不存在', { operation });
  }
  if (project.visibility === 'private' && project.createdByUserId !== actor.userId) {
    throw new DomainError('FORBIDDEN', '该视频草稿为成员私有，暂不可访问', { operation });
  }
}

export async function requireVisibleVideoProject(
  db: AppDatabase,
  actor: VideoActor,
  projectId: string,
  operation = 'video.project.read',
) {
  const [row] = await db
    .select()
    .from(videoProjects)
    .where(and(eq(videoProjects.id, projectId), eq(videoProjects.enterpriseId, actor.enterpriseId)));
  if (!row) {
    throw new DomainError('NOT_FOUND', '视频项目不存在', { operation });
  }
  assertProjectVisible(actor, row, operation);
  return row;
}

export function assertRevisionMatches(
  currentRevision: number,
  expectedRevision: number | undefined,
  operation: string,
): void {
  if (expectedRevision === undefined) return;
  if (currentRevision !== expectedRevision) {
    throw new DomainError(
      'CONFLICT',
      `项目修订已更新（当前 v${currentRevision}，请求基于 v${expectedRevision}），请刷新后重试`,
      { operation },
    );
  }
}

/**
 * Resolves a video-media file identifier across both `member_workspace_files` and `campaign_assets`
 * so previews, first-frame img2vid, audio analysis, and MP4 rendering share one unified lookup.
 */
export async function resolveVideoMediaObject(
  db: AppDatabase,
  enterpriseId: string,
  fileId: string,
): Promise<{ objectKey: string; mimeType: string; filename: string } | null> {
  const [wsFile] = await db
    .select({
      objectKey: memberWorkspaceFiles.objectKey,
      mimeType: memberWorkspaceFiles.mimeType,
      filename: memberWorkspaceFiles.filename,
    })
    .from(memberWorkspaceFiles)
    .where(and(eq(memberWorkspaceFiles.id, fileId), eq(memberWorkspaceFiles.enterpriseId, enterpriseId)))
    .limit(1);
  if (wsFile) return wsFile;

  const [asset] = await db
    .select({
      id: campaignAssets.id,
      objectKey: campaignAssets.objectKey,
      mimeType: campaignAssets.mimeType,
    })
    .from(campaignAssets)
    .where(and(eq(campaignAssets.id, fileId), eq(campaignAssets.enterpriseId, enterpriseId)))
    .limit(1);
  if (!asset) return null;
  const ext =
    asset.mimeType === 'image/jpeg'
      ? 'jpg'
      : asset.mimeType === 'image/webp'
        ? 'webp'
        : asset.mimeType === 'video/mp4'
          ? 'mp4'
          : 'png';
  return {
    objectKey: asset.objectKey,
    mimeType: asset.mimeType,
    filename: `asset-${asset.id.slice(0, 8)}.${ext}`,
  };
}
