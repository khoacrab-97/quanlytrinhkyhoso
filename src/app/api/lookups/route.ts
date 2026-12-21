import { prisma } from "@/lib/prisma";
import { handler } from "@/server/api";

/** Danh mục đang hoạt động phục vụ form và bộ lọc */
export const GET = handler(async ({ user }) => {
  const [projectRows, typeRows, departments, users, contractors, statuses, errorCategories, customFields] = await Promise.all([
    prisma.project.findMany({ where: { active: true }, select: { id: true, code: true, name: true, investor: true, investorId: true, partners: { select: { contractorId: true } } }, orderBy: { code: "asc" } }),
    prisma.documentType.findMany({ where: { active: true }, select: { id: true, code: true, name: true, departmentIds: true }, orderBy: { name: "asc" } }),
    prisma.department.findMany({ where: { active: true }, select: { id: true, code: true, name: true, divisions: { where: { active: true }, select: { id: true, name: true }, orderBy: { code: "asc" } } }, orderBy: { name: "asc" } }),
    prisma.user.findMany({ where: { active: true }, select: { id: true, fullName: true, departmentId: true, divisionId: true, position: true, role: true, isRelatedPerson: true, isDeptManager: true }, orderBy: { fullName: "asc" } }),
    prisma.contractor.findMany({ where: { active: true }, select: { id: true, code: true, name: true, kind: true }, orderBy: { name: "asc" } }),
    prisma.documentStatus.findMany({ where: { active: true }, select: { id: true, code: true, name: true, color: true, category: true }, orderBy: { order: "asc" } }),
    prisma.errorCategory.findMany({
      where: { active: true },
      orderBy: { order: "asc" },
      select: { id: true, code: true, name: true, attributable: true, reasons: { where: { active: true }, orderBy: { order: "asc" }, select: { id: true, name: true } } },
    }),
    prisma.customField.findMany({ where: { active: true }, orderBy: { order: "asc" } }),
  ]);
  // Bỏ id của phòng ban đã xóa (loại hồ sơ chỉ còn phòng ban đã xóa thì thành dùng chung)
  const deptIds = new Set((await prisma.department.findMany({ select: { id: true } })).map((d) => d.id));
  const types = typeRows.map((t) => ({ ...t, departmentIds: t.departmentIds.filter((id) => deptIds.has(id)) }));
  const projects = projectRows.map(({ partners, ...p }) => ({ ...p, partnerIds: partners.map((x) => x.contractorId) }));
  return { projects, types, departments, users, contractors, statuses, errorCategories, customFields, me: { id: user.id, role: user.role } };
});
