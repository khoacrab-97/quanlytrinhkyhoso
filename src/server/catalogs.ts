// Danh mục dùng chung - cấu hình CRUD tổng quát cho từng loại danh mục.
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { AppErrorLite } from "./errors";

const str = (max = 200) => z.string().trim().min(1, "Không được để trống").max(max);
const optStr = (max = 500) => z.string().trim().max(max).optional().nullable().transform((v) => v || null);
const optId = z.string().optional().nullable().transform((v) => v || null);
const optDate = z.union([z.coerce.date(), z.literal(""), z.null()]).optional().transform((v) => (v ? v : null));
const code = z.string().trim().min(1, "Nhập mã").max(30).regex(/^[A-Za-z0-9._-]+$/, "Mã chỉ gồm chữ, số, dấu . _ -");

/** ID của CĐT / NCC / thầu phụ: tiền tố theo phân loại + 3 số, đếm riêng từng loại (vd CDT-001, NCC-012, TP-003) */
const PARTNER_PREFIX: Record<string, string> = { INVESTOR: "CDT", SUPPLIER: "NCC", SUBCONTRACTOR: "TP" };
export async function nextContractorCode(kind: string) {
  const prefix = PARTNER_PREFIX[kind] ?? "NCC";
  return nextCode(prefix, await prisma.contractor.findMany({ where: { code: { startsWith: `${prefix}-` } }, select: { code: true } }));
}

/** ID của công trình: cùng kiểu, theo phân loại (DT-001, DA-001, VHCT-001) */
const PROJECT_PREFIX: Record<string, string> = { MAINTENANCE: "DT", CONSTRUCTION: "DA", OPERATION: "VHCT" };
async function nextProjectCode(kind: string) {
  const prefix = PROJECT_PREFIX[kind];
  return nextCode(prefix, await prisma.project.findMany({ where: { code: { startsWith: `${prefix}-` } }, select: { code: true } }));
}

function nextCode(prefix: string, rows: { code: string }[]) {
  const max = Math.max(0, ...rows.map((r) => Number(r.code.slice(prefix.length + 1)) || 0));
  return `${prefix}-${String(max + 1).padStart(3, "0")}`;
}

type Delegate = {
  findMany: (a: unknown) => Promise<unknown[]>;
  create: (a: unknown) => Promise<{ id: string }>;
  update: (a: unknown) => Promise<unknown>;
  delete: (a: unknown) => Promise<unknown>;
  findUnique: (a: unknown) => Promise<Record<string, unknown> | null>;
};

type Cfg = {
  label: string;
  model: () => Delegate;
  schema: z.ZodTypeAny;
  include?: Record<string, unknown>;
  orderBy?: unknown;
  /** Sắp xếp sau khi đọc, theo tiếng Việt (không phụ thuộc collation của Postgres) */
  sort?: (a: Record<string, unknown>, b: Record<string, unknown>) => number;
  search?: string[];
  filterKeys?: string[];
  /** Lọc theo cột dạng danh sách: giữ mục có chứa giá trị được chọn */
  arrayFilterKeys?: string[];
  beforeSave?: (data: Record<string, unknown>, existing: Record<string, unknown> | null, actorId: string) => Promise<void> | void;
  beforeDelete?: (existing: Record<string, unknown>) => Promise<void> | void;
  /** Chuyển dữ liệu đã kiểm tra thành dữ liệu ghi Prisma (vd: quan hệ nhiều-nhiều) */
  toData?: (data: Record<string, unknown>, isUpdate: boolean) => Record<string, unknown>;
};

const m = <T,>(x: T) => x as unknown as Delegate;

export const CATALOGS: Record<string, Cfg> = {
  projects: {
    label: "Công trình / dự án",
    model: () => m(prisma.project),
    // ID (cột code) do hệ thống tự cấp theo phân loại, không nhập tay
    schema: z.object({
      kind: z.enum(["MAINTENANCE", "CONSTRUCTION", "OPERATION"], { error: "Chọn phân loại" }).nullable().optional(), name: str(300), investor: optStr(300), location: optStr(300), startDate: optDate, endDate: optDate, description: optStr(2000),
      active: z.boolean().default(true),
    }),
    // Chủ đầu tư nhập theo tên: khớp danh mục CĐT (loại Chủ đầu tư), chưa có thì tự thêm vào danh mục; lưu kèm tên để hiển thị.
    // Thêm mới bắt buộc có Chủ đầu tư (công trình cũ chưa có Chủ đầu tư vẫn sửa / ngừng dùng được)
    beforeSave: async (data, existing, actorId) => {
      // Phân loại: bắt buộc khi thêm mới; công trình cũ chưa phân loại vẫn sửa / ngừng dùng được
      const kind = data.kind as string | null | undefined;
      if (!kind && (!existing || existing.kind)) throw new AppErrorLite(400, "Chọn phân loại công trình");
      // Cấp ID khi thêm mới hoặc đổi phân loại. Mã cũ (chưa đánh số lại) thì giữ nguyên khi phân loại
      const numbered = !!existing?.kind && new RegExp(`^${PROJECT_PREFIX[existing.kind as string]}-\\d+$`).test(existing.code as string);
      if (kind && (!existing || (numbered && existing.kind !== kind))) data.code = await nextProjectCode(kind);

      const name = data.investor as string | null;
      if (!name) {
        if (!existing) throw new AppErrorLite(400, "Nhập Chủ đầu tư cho công trình");
        data.investorId = null;
        return;
      }
      // So khớp tên không phân biệt hoa/thường trong code (lower() của Postgres phụ thuộc locale, có thể sai với chữ có dấu)
      const investors = await prisma.contractor.findMany({ where: { kind: "INVESTOR" }, select: { id: true, name: true } });
      const inv = investors.find((x) => x.name.trim().toLowerCase() === name.toLowerCase())
        ?? (await prisma.contractor.create({ data: { code: await nextContractorCode("INVESTOR"), name, kind: "INVESTOR", createdById: actorId }, select: { id: true, name: true } }));
      data.investorId = inv.id;
      data.investor = inv.name;
    },
    include: { createdBy: { select: { id: true, fullName: true } }, _count: { select: { documents: true, members: true } } },
    // Theo Chủ đầu tư (chưa có Chủ đầu tư xếp cuối), rồi tên công trình A-Z
    sort: (a, b) => Number(!a.investor) - Number(!b.investor) || String(a.investor ?? "").localeCompare(String(b.investor ?? ""), "vi") || String(a.name).localeCompare(String(b.name), "vi"),
    search: ["code", "name", "investor"],
    filterKeys: ["kind"],
  },
  documentTypes: {
    label: "Loại hồ sơ",
    model: () => m(prisma.documentType),
    schema: z.object({ code, name: str(300), departmentIds: z.array(z.string().min(1)).default([]), description: optStr(), active: z.boolean().default(true) }),
    include: { createdBy: { select: { id: true, fullName: true } }, _count: { select: { documents: true } } },
    orderBy: { code: "asc" },
    search: ["code", "name"],
    arrayFilterKeys: ["departmentIds"],
  },
  departments: {
    label: "Bộ phận",
    model: () => m(prisma.department),
    schema: z.object({ code, name: str(), description: optStr(), active: z.boolean().default(true) }),
    include: { _count: { select: { users: true, documents: true } } },
    orderBy: { code: "asc" },
    search: ["code", "name"],
    // Phòng ban Admin (của tài khoản admin) bị khóa
    beforeSave: (data, existing) => {
      if (existing?.code === "ADMIN" && (data.code !== "ADMIN" || data.name !== "Admin" || data.active === false)) {
        throw new AppErrorLite(400, "Phòng ban Admin của tài khoản admin được khóa, không sửa được");
      }
    },
    beforeDelete: (existing) => {
      if (existing.code === "ADMIN") throw new AppErrorLite(400, "Phòng ban Admin của tài khoản admin được khóa, không xóa được");
    },
  },
  divisions: {
    label: "Khối",
    model: () => m(prisma.division),
    schema: z.object({ code, name: str(), departmentId: z.string().min(1, "Chọn phòng ban"), active: z.boolean().default(true) }),
    include: { department: { select: { id: true, name: true } }, _count: { select: { users: true } } },
    orderBy: [{ department: { code: "asc" } }, { code: "asc" }],
    search: ["code", "name"],
    filterKeys: ["departmentId"],
  },
  contractors: {
    label: "Nhà thầu / đơn vị liên quan",
    model: () => m(prisma.contractor),
    // ID (cột code) do hệ thống tự cấp theo phân loại, không nhập tay
    schema: z.object({ name: str(300), kind: z.enum(["INVESTOR", "SUPPLIER", "SUBCONTRACTOR"], { error: "Chọn phân loại" }), taxCode: optStr(20), contact: optStr(300), active: z.boolean().default(true) }),
    include: { createdBy: { select: { id: true, fullName: true } }, _count: { select: { documents: true } } },
    orderBy: { code: "asc" },
    search: ["code", "name", "taxCode"],
    filterKeys: ["kind"],
    // Đổi tên Chủ đầu tư thì cập nhật tên hiển thị ở các công trình
    beforeSave: async (data, existing) => {
      // Thêm mới hoặc đổi phân loại -> cấp ID mới theo phân loại
      if (!existing || existing.kind !== data.kind) data.code = await nextContractorCode(data.kind as string);
      if (existing && existing.name !== data.name) await prisma.project.updateMany({ where: { investorId: existing.id as string }, data: { investor: data.name as string } });
    },
  },
  recipients: {
    label: "Người nhận trình ký",
    model: () => m(prisma.recipient),
    schema: z.object({ name: str(), title: optStr(200), organization: optStr(300), userId: optId, departmentId: optId, active: z.boolean().default(true) }),
    include: { user: { select: { id: true, fullName: true } }, department: { select: { id: true, name: true } }, _count: { select: { documents: true } } },
    orderBy: { name: "asc" },
    search: ["name", "organization", "title"],
  },
  errorCategories: {
    label: "Nhóm lỗi",
    model: () => m(prisma.errorCategory),
    schema: z.object({ code, name: str(), description: optStr(), order: z.coerce.number().int().default(0), attributable: z.boolean().default(true), active: z.boolean().default(true) }),
    include: { createdBy: { select: { id: true, fullName: true } }, _count: { select: { reasons: true, errors: true } } },
    orderBy: { order: "asc" },
    search: ["code", "name"],
  },
  errorReasons: {
    label: "Nguyên nhân trả hồ sơ",
    model: () => m(prisma.errorReason),
    schema: z.object({ code, name: str(300), categoryId: z.string().min(1, "Chọn nhóm lỗi"), order: z.coerce.number().int().default(0), active: z.boolean().default(true) }),
    include: { createdBy: { select: { id: true, fullName: true } }, category: { select: { id: true, name: true } }, _count: { select: { errors: true } } },
    orderBy: [{ category: { order: "asc" } }, { order: "asc" }],
    search: ["code", "name"],
    filterKeys: ["categoryId"],
  },
  statuses: {
    label: "Trạng thái hồ sơ",
    model: () => m(prisma.documentStatus),
    schema: z.object({
      code, name: str(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Màu dạng #RRGGBB"),
      category: z.enum(["DRAFT", "SUBMITTED", "REVIEWING", "RETURNED", "REVISING", "APPROVED", "COMPLETED", "CANCELLED"]),
      order: z.coerce.number().int().default(0), active: z.boolean().default(true),
    }),
    include: { _count: { select: { documents: true } } },
    orderBy: { order: "asc" },
    search: ["code", "name"],
    beforeSave: (data, existing) => {
      if (existing?.isSystem) {
        if (data.code !== existing.code) throw new AppErrorLite(400, "Không được đổi mã của trạng thái hệ thống");
        if (data.category !== existing.category) throw new AppErrorLite(400, "Không được đổi nhóm của trạng thái hệ thống");
        if (data.active === false) throw new AppErrorLite(400, "Không được vô hiệu hóa trạng thái hệ thống");
      }
    },
    beforeDelete: (existing) => {
      if (existing.isSystem) throw new AppErrorLite(400, "Không được xóa trạng thái hệ thống");
    },
  },
  workflows: {
    label: "Quy trình xử lý",
    model: () => m(prisma.workflow),
    schema: z.object({ code, name: str(300), description: optStr(), active: z.boolean().default(true) }),
    include: { steps: { orderBy: { order: "asc" }, include: { department: { select: { name: true } } } }, _count: { select: { documentTypes: true } } },
    orderBy: { code: "asc" },
    search: ["code", "name"],
  },
  workflowSteps: {
    label: "Bước quy trình / thời gian xử lý tiêu chuẩn",
    model: () => m(prisma.workflowStep),
    schema: z.object({
      workflowId: z.string().min(1, "Chọn quy trình"), order: z.coerce.number().int().min(1), name: str(300),
      departmentId: optId, slaDays: z.coerce.number().min(0.1).max(365), active: z.boolean().default(true),
    }),
    include: { workflow: { select: { id: true, name: true } }, department: { select: { id: true, name: true } } },
    orderBy: [{ workflow: { code: "asc" } }, { order: "asc" }],
    search: ["name"],
    filterKeys: ["workflowId"],
  },
  customFields: {
    label: "Trường dữ liệu mở rộng",
    model: () => m(prisma.customField),
    schema: z.object({
      key: z.string().trim().min(1).max(40).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, "Khóa bắt đầu bằng chữ, chỉ gồm chữ/số/_"),
      label: str(), type: z.enum(["TEXT", "NUMBER", "DATE", "SELECT", "BOOLEAN"]),
      options: z.array(z.string().trim().min(1)).default([]), required: z.boolean().default(false),
      order: z.coerce.number().int().default(0), active: z.boolean().default(true),
    }),
    orderBy: { order: "asc" },
    search: ["key", "label"],
  },
};

export function getCatalog(entity: string) {
  const c = CATALOGS[entity];
  if (!c) throw new AppErrorLite(404, "Danh mục không tồn tại");
  return c;
}

export async function listCatalog(entity: string, params: URLSearchParams) {
  const c = getCatalog(entity);
  const where: Record<string, unknown> = {};
  const q = params.get("q")?.trim();
  if (q && c.search) where.OR = c.search.map((f) => ({ [f]: { contains: q, mode: "insensitive" } }));
  if (params.get("active") === "true") where.active = true;
  for (const k of c.filterKeys ?? []) if (params.get(k)) where[k] = params.get(k);
  for (const k of c.arrayFilterKeys ?? []) if (params.get(k)) where[k] = { has: params.get(k) };
  const rows = (await c.model().findMany({ where, include: c.include, orderBy: c.orderBy })) as Record<string, unknown>[];
  return c.sort ? rows.sort(c.sort) : rows;
}
