import { adminUsers, createDb, loadRuntimeConfig } from '@dofwd-company/db';
import { eq } from 'drizzle-orm';
import { hashPassword } from '../services/password.js';

const username = process.argv[2]?.trim();
const password = process.argv[3];

if (!username || !password || password.length < 8) {
  console.error('用法: pnpm admin:init <管理员用户名> <至少8位密码>');
  process.exit(1);
}

const config = loadRuntimeConfig();
const dbHandle = createDb(config.databaseUrl);
try {
  const [existing] = await dbHandle.db
    .select()
    .from(adminUsers)
    .where(eq(adminUsers.username, username));
  if (existing) {
    console.log(`管理员账号「${username}」已存在，保留既有账号与权限。`);
  } else {
    await dbHandle.db.insert(adminUsers).values({
      username,
      displayName: username,
      passwordHash: hashPassword(password),
      isOwner: true,
    });
    console.log(`已创建平台管理员账号「${username}」（独立入口 /admin/login）。`);
  }
} finally {
  await dbHandle.close();
}
