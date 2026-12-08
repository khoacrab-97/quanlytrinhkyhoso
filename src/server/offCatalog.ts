// Tên Công trình / CĐT / NCC / thầu phụ nhập tay ngoài danh mục, trên hồ sơ (projectText / contractorText) hoặc trên phiếu trình ký
// (ô Dự án / Công trình, ô Tên Chủ đầu tư / NCC / thầu phụ). Tên mới được ghi nhận (OffCatalogName) và báo Quản trị viên;
// Quản trị viên xem xét rồi thêm vào danh mục hoặc gán vào mục có sẵn (các hồ sơ mang tên đó chuyển sang mục danh mục).
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { audit } from "./audit";
import { AppErrorLite } from "./errors";

type Tx = Prisma.TransactionClient | PrismaClient;
export type OffCatalogKind = "project" | "contractor";

const KINDS = ["project", "contractor"] as const;
const TEXT = { project: "projectText", contractor: "contractorText" } as const;
const LABEL = { project: "Công trình / dự án", contractor: "CĐT / NCC / thầu phụ" } as const;
/** So tên không phân biệt hoa thường (so trong mã: không phụ thuộc locale của CSDL với chữ có dấu) */
const same = (a: string | null | undefined, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

const catalogNames = (tx: Tx, kind: OffCatalogKind) =>
  kind === "project" ? tx.project.findMany({ select: { name: true } }) : tx.contractor.findMany({ select: { name: true } });

/**
 * Gọi sau khi lưu hồ sơ / phiếu: tên chưa có trong danh mục và chưa được ghi nhận -> ghi nhận + thông báo Quản trị viên.
 * Tên đã ghi nhận (kể cả đã xem xét) không báo lại.
 */
export async function reportOffCatalog(tx: Tx, doc: { id: string; code: string }, names: Partial<Record<OffCatalogKind, string | null | undefined>>) {
  for (const kind of KINDS) {
    const text = names[kind]?.trim();
    if (!text) continue;
    if ((await catalogNames(tx, kind)).some((x) => same(x.name, text))) continue;
    const known = await tx.offCatalogName.findMany({ where: { kind }, select: { name: true } });
    if (known.some((x) => same(x.name, text))) continue;
    await tx.offCatalogName.create({ data: { kind, name: text, documentId: doc.id } });
    const admins = await tx.user.findMany({ where: { role: "ADMIN", active: true, deletedAt: null }, select: { id: true } });
    await tx.notification.createMany({
      data: admins.map((a) => ({
        userId: a.id, type: "OFF_CATALOG", documentId: doc.id, link: "/catalogs?tab=offCatalog",
        title: `${LABEL[kind]} mới ngoài danh mục`,
        message: `"${text}" (hồ sơ ${doc.code}) chưa có trong danh mục. Xem xét thêm mới hoặc gán vào mục có sẵn.`,
      })),
    });
  }
}

/** Hồ sơ (chưa xóa) đang mang tên nhập tay */
async function docsWithText(tx: Tx, kind: OffCatalogKind, text: string) {
  const rows = await tx.document.findMany({ where: { deletedAt: null, [TEXT[kind]]: { not: null } }, select: { id: true, code: true, projectText: true, contractorText: true, project: { select: { name: true } } } });
  return rows.filter((d) => same(d[TEXT[kind]], text));
}

/** Chủ đầu tư ghi trên phiếu trình ký mới nhất của hồ sơ (không có phiếu: CĐT / NCC của hồ sơ), kèm mục CĐT khớp tên trong danh mục */
async function investorOf(documentId: string, investors: { id: string; name: string }[]) {
  const d = await prisma.document.findUnique({
    where: { id: documentId },
    select: { contractorText: true, contractor: { select: { name: true } }, signingForms: { orderBy: { createdAt: "desc" }, take: 1, select: { content: true } } },
  });
  const fromForm = (d?.signingForms[0]?.content as { partnerName?: string } | undefined)?.partnerName?.trim();
  const name = fromForm || d?.contractor?.name || d?.contractorText?.trim();
  if (!name) return null;
  return { name, id: investors.find((x) => same(x.name, name))?.id ?? null };
}

/** Tên đã ghi nhận, chờ Quản trị viên xem xét (bỏ tên đã được thêm vào danh mục bằng cách khác) */
export async function listOffCatalog() {
  const rows = await prisma.offCatalogName.findMany({
    where: { resolvedAt: null },
    include: { document: { select: { id: true, code: true, projectText: true, project: { select: { name: true } } } } },
    orderBy: { createdAt: "desc" },
  });
  const catalog = { project: await catalogNames(prisma, "project"), contractor: await catalogNames(prisma, "contractor") };
  const investors = await prisma.contractor.findMany({ where: { kind: "INVESTOR" }, select: { id: true, name: true } });
  const out = [];
  for (const r of rows) {
    const kind = r.kind as OffCatalogKind;
    if (catalog[kind].some((x) => same(x.name, r.name))) continue;
    // Hồ sơ đang mang tên này; tên chỉ gõ trên phiếu trình ký thì hiện hồ sơ ghi nhận lần đầu
    const docs = await docsWithText(prisma, kind, r.name);
    if (r.document && !docs.some((d) => d.id === r.document!.id)) docs.unshift({ ...r.document, contractorText: null });
    // Công trình: Chủ đầu tư theo phiếu trình ký của hồ sơ ghi nhận (điền sẵn khi thêm vào danh mục)
    const src = r.document?.id ?? docs[0]?.id;
    const investor = kind === "project" && src ? await investorOf(src, investors) : null;
    out.push({ id: r.id, kind, name: r.name, createdAt: r.createdAt, investor, docs: docs.map((d) => ({ id: d.id, code: d.code, project: d.project?.name ?? d.projectText })) });
  }
  return out;
}

/** Quản trị viên gỡ tên khỏi danh sách chờ xem xét (không thêm vào danh mục): hồ sơ giữ nguyên tên nhập tay, tên này không báo lại */
export async function dismissOffCatalog(id: string, actorId: string, ip?: string | null) {
  const row = await prisma.offCatalogName.findUnique({ where: { id } });
  if (!row) throw new AppErrorLite(404, "Tên ngoài danh mục không tồn tại");
  await prisma.offCatalogName.update({ where: { id }, data: { resolvedAt: new Date() } });
  await audit({ userId: actorId, action: "offCatalog.dismiss", entity: row.kind === "project" ? "projects" : "contractors", entityId: row.id, detail: { name: row.name }, ip });
}

/** Quản trị viên gán tên đã ghi nhận vào mục danh mục: mọi hồ sơ mang tên đó chuyển sang mục này, tên được đánh dấu đã xem xét */
export async function resolveOffCatalog(input: { id: string; targetId: string }, actorId: string, ip?: string | null) {
  const row = await prisma.offCatalogName.findUnique({ where: { id: input.id } });
  if (!row) throw new AppErrorLite(404, "Tên ngoài danh mục không tồn tại");
  const kind = row.kind as OffCatalogKind;
  const target = kind === "project"
    ? await prisma.project.findUnique({ where: { id: input.targetId }, select: { id: true, name: true } })
    : await prisma.contractor.findUnique({ where: { id: input.targetId }, select: { id: true, name: true } });
  if (!target) throw new AppErrorLite(400, `${LABEL[kind]} không có trong danh mục`);
  const ids = (await docsWithText(prisma, kind, row.name)).map((d) => d.id);
  const data = kind === "project" ? { projectId: target.id, projectText: null } : { contractorId: target.id, contractorText: null };
  const [r] = await prisma.$transaction([
    prisma.document.updateMany({ where: { id: { in: ids } }, data }),
    prisma.offCatalogName.update({ where: { id: row.id }, data: { resolvedAt: new Date() } }),
  ]);
  await audit({ userId: actorId, action: "offCatalog.resolve", entity: kind === "project" ? "projects" : "contractors", entityId: target.id, detail: { name: row.name, target: target.name, documents: r.count }, ip });
  return { updated: r.count };
}
