import "server-only";
import { cookies } from "next/headers";
import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { SESSION_COOKIE, verifySession } from "@/lib/token";
import { BKS_DEPARTMENT_CODE } from "./approval";
import { approvalRoleOf, type ApprovalRoleName } from "@/lib/permissions";

export type CurrentUser = {
  id: string;
  username: string;
  fullName: string;
  role: "ADMIN" | "MANAGER" | "STAFF" | "VIEWER";
  dataScope: "ALL" | "DEPARTMENT" | "PROJECT" | "OWN";
  departmentId: string | null;
  departmentName: string | null;
  /** Khối (Phụ trách liên quan theo dõi hồ sơ của khối mình) */
  divisionId: string | null;
  position: string | null;
  projectIds: string[];
  /** Thành viên Ban kiểm soát (phòng ban mã BKS): xem và xác nhận hồ sơ của mọi phòng ban */
  isBks: boolean;
  /** Vai trò trình ký (ô Vai trò khi tạo người dùng) */
  approvalRole: ApprovalRoleName;
  /** Danh mục được ủy quyền thêm mới */
  catalogGrants: string[];
  preferences: Record<string, unknown>;
};

/** Lấy người dùng hiện tại (đã kiểm tra tài khoản còn hoạt động). Cache trong 1 request. */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const store = await cookies();
  const session = await verifySession(store.get(SESSION_COOKIE)?.value);
  if (!session) return null;
  const u = await prisma.user.findUnique({
    where: { id: session.sub },
    include: { department: true, projects: { select: { projectId: true } } },
  });
  if (!u || !u.active || u.sessionVersion !== session.ver) return null;
  return {
    id: u.id,
    username: u.username,
    fullName: u.fullName,
    role: u.role,
    dataScope: u.dataScope,
    departmentId: u.departmentId,
    departmentName: u.department?.name ?? null,
    divisionId: u.divisionId,
    position: u.position,
    projectIds: u.projects.map((p) => p.projectId),
    isBks: u.department?.code === BKS_DEPARTMENT_CODE,
    approvalRole: approvalRoleOf({ role: u.role, isBks: u.department?.code === BKS_DEPARTMENT_CODE, isDeptManager: u.isDeptManager, isRelatedPerson: u.isRelatedPerson }),
    catalogGrants: u.catalogGrants,
    preferences: (u.preferences as Record<string, unknown>) ?? {},
  };
});
