// Tên Công trình / CĐT / NCC / thầu phụ nhập tay ngoài danh mục (lưu trên hồ sơ: projectText / contractorText).
// Có tên mới -> báo Quản trị viên; Quản trị viên xem xét rồi thêm vào danh mục hoặc gán vào mục có sẵn (các hồ sơ mang tên đó chuyển sang mục danh mục).
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { audit } from "./audit";
import { AppErrorLite } from "./errors";

type Tx = Prisma.TransactionClient | PrismaClient;
export type OffCatalogKind = "project" | "contractor";

const TEXT = { project: "projectText", contractor: "contractorText" } as const;
const LABEL = { project: "Công trình / dự án", contractor: "CĐT / NCC / thầu phụ" } as const;
/** So tên không phân biệt hoa thường (so trong mã: không phụ thuộc locale của CSDL với chữ có dấu) */
const same = (a: string | null | undefined, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();
/** Hồ sơ (chưa xóa) đang mang tên nhập tay */
async function docsWithText(tx: Tx, kind: OffCatalogKind, text: string) {
  const rows = await tx.document.findMany({ where: { deletedAt: null, [TEXT[kind]]: { not: null } }, select: { id: true, projectText: true, contractorText: true } });
  return rows.filter((d) => same(d[TEXT[kind]], text)).map((d) => d.id);
}

/** Gọi sau khi lưu hồ sơ: tên nhập tay chưa có trong danh mục và chưa hồ sơ nào khác dùng -> thông báo Quản trị viên */
export async function reportOffCatalog(
  tx: Tx,
  doc: { id: string; code: string; projectText: string | null; contractorText: string | null },
  before?: { projectText: string | null; contractorText: string | null },
) {
  for (const kind of ["project", "contractor"] as const) {
    const text = doc[TEXT[kind]]?.trim();
    if (!text || (before && same(before[TEXT[kind]], text))) continue;
    const names = kind === "project" ? await tx.project.findMany({ select: { name: true } }) : await tx.contractor.findMany({ select: { name: true } });
    if (names.some((x) => same(x.name, text))) continue;
    if ((await docsWithText(tx, kind, text)).some((id) => id !== doc.id)) continue;
    const admins = await tx.user.findMany({ where: { role: "ADMIN", active: true, deletedAt: null }, select: { id: true } });
    if (!admins.length) continue;
    await tx.notification.createMany({
      data: admins.map((a) => ({
        userId: a.id, type: "OFF_CATALOG", documentId: doc.id, link: "/catalogs?tab=offCatalog",
        title: `${LABEL[kind]} mới ngoài danh mục`,
        message: `"${text}" (hồ sơ ${doc.code}) chưa có trong danh mục. Xem xét thêm mới hoặc gán vào mục có sẵn.`,
      })),
    });
  }
}

/** Danh sách tên nhập tay đang dùng trên hồ sơ, gộp theo tên (không phân biệt hoa thường) */
export async function listOffCatalog() {
  const docs = await prisma.document.findMany({
    where: { deletedAt: null, OR: [{ projectText: { not: null } }, { contractorText: { not: null } }] },
    select: { id: true, code: true, projectText: true, contractorText: true, createdAt: true, project: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  const groups = new Map<string, { kind: OffCatalogKind; name: string; lastAt: Date; docs: { id: string; code: string; project: string | null }[] }>();
  for (const d of docs) {
    for (const kind of ["project", "contractor"] as const) {
      const text = d[TEXT[kind]]?.trim();
      if (!text) continue;
      const key = `${kind}:${text.toLowerCase()}`;
      const g = groups.get(key) ?? { kind, name: text, lastAt: d.createdAt, docs: [] };
      g.docs.push({ id: d.id, code: d.code, project: d.project?.name ?? d.projectText });
      groups.set(key, g);
    }
  }
  return [...groups.values()];
}

/** Quản trị viên gán tên nhập tay vào mục danh mục: mọi hồ sơ mang tên đó chuyển sang mục này */
export async function resolveOffCatalog(input: { kind: OffCatalogKind; name: string; targetId: string }, actorId: string, ip?: string | null) {
  const { kind, name, targetId } = input;
  const target = kind === "project"
    ? await prisma.project.findUnique({ where: { id: targetId }, select: { id: true, name: true } })
    : await prisma.contractor.findUnique({ where: { id: targetId }, select: { id: true, name: true } });
  if (!target) throw new AppErrorLite(400, `${LABEL[kind]} không có trong danh mục`);
  const ids = await docsWithText(prisma, kind, name);
  const data = kind === "project" ? { projectId: target.id, projectText: null } : { contractorId: target.id, contractorText: null };
  const r = await prisma.document.updateMany({ where: { id: { in: ids } }, data });
  await audit({ userId: actorId, action: "offCatalog.resolve", entity: kind === "project" ? "projects" : "contractors", entityId: target.id, detail: { name, target: target.name, documents: r.count }, ip });
  return { updated: r.count };
}
