import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { handler, clientIp, parseBody } from "@/server/api";
import { audit } from "@/server/audit";
import { purgeDeletedDocument, purgeSoftDeletedDocuments, restoreDocument } from "@/server/documents";

export const GET = handler(async () => {
  const rows = await prisma.document.findMany({
    where: { deletedAt: { not: null } },
    orderBy: { deletedAt: "desc" },
    select: { id: true, code: true, title: true, deletedAt: true, preparer: { select: { fullName: true } } },
  });
  return { deleted: rows.length, rows };
}, { perm: "system.manage" });

/** Khôi phục hoặc xóa hẳn khỏi CSDL một hồ sơ đã xóa */
export const POST = handler(
  async ({ req, user }) => {
    const { id, action } = await parseBody(req, z.object({ id: z.string().min(1), action: z.enum(["restore", "purge"]) }));
    const doc = await prisma.document.findUnique({ where: { id }, select: { code: true, title: true } });
    if (action === "restore") await restoreDocument(id);
    else await purgeDeletedDocument(id);
    await audit({ userId: user.id, action: action === "restore" ? "document.restore" : "document.purge", entity: "Document", entityId: id, detail: doc, ip: clientIp(req) });
    return { ok: true };
  },
  { perm: "system.manage" },
);

/** Dọn hẳn khỏi CSDL các hồ sơ đã xóa mềm (đang bị ẩn) */
export const DELETE = handler(
  async ({ req, user }) => {
    const r = await purgeSoftDeletedDocuments();
    await audit({ userId: user.id, action: "system.purge_deleted", entity: "System", detail: r, ip: clientIp(req) });
    return r;
  },
  { perm: "system.manage" },
);
