import { prisma } from "@/lib/prisma";
import { handler, clientIp } from "@/server/api";
import { audit } from "@/server/audit";
import { purgeSoftDeletedDocuments } from "@/server/documents";

export const GET = handler(async () => ({
  deleted: await prisma.document.count({ where: { deletedAt: { not: null } } }),
}), { perm: "system.manage" });

/** Dọn hẳn khỏi CSDL các hồ sơ đã xóa mềm (đang bị ẩn) */
export const DELETE = handler(
  async ({ req, user }) => {
    const r = await purgeSoftDeletedDocuments();
    await audit({ userId: user.id, action: "system.purge_deleted", entity: "System", detail: r, ip: clientIp(req) });
    return r;
  },
  { perm: "system.manage" },
);
