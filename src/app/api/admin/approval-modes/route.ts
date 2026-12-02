// Chế độ xác nhận các bước trình ký theo từng phòng ban (Quản trị → Cấu hình)
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { PREPARER_CONFIRM_MODES } from "@/lib/constants";
import { handler, clientIp, parseBody } from "@/server/api";
import { audit } from "@/server/audit";

export const GET = handler(async () => {
  return prisma.department.findMany({
    where: { active: true, code: { not: "ADMIN" } },
    orderBy: { name: "asc" },
    select: { id: true, code: true, name: true, preparerConfirmMode: true },
  });
}, { perm: "system.manage" });

/** Lưu chế độ cho các phòng ban: { departmentId: "0" | "1" | "2" } */
export const PUT = handler(
  async ({ req, user }) => {
    const modes = Object.keys(PREPARER_CONFIRM_MODES) as [string, ...string[]];
    const body = await parseBody(req, z.record(z.string().min(1), z.enum(modes)));
    await prisma.$transaction(Object.entries(body).map(([id, mode]) => prisma.department.update({ where: { id }, data: { preparerConfirmMode: mode } })));
    await audit({ userId: user.id, action: "settings.approval_modes", entity: "Department", detail: body, ip: clientIp(req) });
    return { ok: true };
  },
  { perm: "system.manage" },
);
