import { z } from "zod";
import { handler, clientIp, parseBody } from "@/server/api";
import { dismissOffCatalog, listOffCatalog, resolveOffCatalog } from "@/server/offCatalog";

/** Tên Công trình / CĐT / NCC / thầu phụ nhập tay ngoài danh mục (Quản trị viên xem xét) */
export const GET = handler(async () => listOffCatalog(), { perm: "catalog.manage" });

/** Gán tên đã ghi nhận vào mục danh mục (có sẵn hoặc vừa thêm mới) */
export const POST = handler(
  async ({ req, user }) => {
    const body = await parseBody(req, z.object({ id: z.string().min(1), targetId: z.string().min(1, "Chọn mục trong danh mục") }));
    return resolveOffCatalog(body, user.id, clientIp(req));
  },
  { perm: "catalog.manage" },
);

/** Gỡ tên khỏi danh sách chờ xem xét, không thêm vào danh mục */
export const DELETE = handler(
  async ({ req, user }) => {
    const body = await parseBody(req, z.object({ id: z.string().min(1) }));
    await dismissOffCatalog(body.id, user.id, clientIp(req));
    return { ok: true };
  },
  { perm: "catalog.manage" },
);
