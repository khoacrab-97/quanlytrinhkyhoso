import type { Prisma } from "@prisma/client";
import type { CurrentUser } from "./session";
import { isPlainStaff } from "@/lib/permissions";
import { STATUS } from "@/lib/constants";

/** Hồ sơ đã tới Ban kiểm soát ít nhất một lần (Quản lý phòng ban đã phê duyệt), kể cả đang bị trả về / trình ký lại */
const REACHED_BKS = [STATUS.STAGE_BKS, STATUS.STAGE_CEO, STATUS.CEO_SIGNED, STATUS.BKS_RETURNED];

/**
 * Điều kiện Prisma giới hạn hồ sơ người dùng được xem (theo dõi):
 *  - Quản trị viên: tất cả
 *  - Ban kiểm soát: hồ sơ đã được Quản lý phòng ban phê duyệt (đã tới Ban kiểm soát), kể cả bị trả về và trình ký lại
 *  - Quản lý phòng ban, Nhân viên: tất cả hồ sơ của phòng mình
 *  - Phụ trách liên quan: hồ sơ của khối mình trong phòng (và hồ sơ của người lập không thuộc khối nào)
 *  - Quyền hệ thống Quản lý / Người xem không có vai trò duyệt: theo Phạm vi dữ liệu được phân quyền
 * Ai cũng thấy hồ sơ do chính mình lập / tạo.
 */
export function documentScopeWhere(user: CurrentUser): Prisma.DocumentWhereInput {
  const base: Prisma.DocumentWhereInput = { deletedAt: null };
  if (user.role === "ADMIN") return base;
  const mine: Prisma.DocumentWhereInput[] = [{ preparerId: user.id }, { createdById: user.id }];
  if (user.approvalRole === "BKS") {
    return { ...base, OR: [...mine, { status: { code: { in: REACHED_BKS } } }, { statusHistory: { some: { toStatus: { code: { in: REACHED_BKS } } } } }] };
  }
  if (user.approvalRole === "RELATED" && user.departmentId) {
    const division = user.divisionId ? { preparer: { OR: [{ divisionId: user.divisionId }, { divisionId: null }] } } : {};
    return { ...base, OR: [...mine, { departmentId: user.departmentId, ...division }] };
  }
  if ((user.approvalRole === "DEPT_MANAGER" || isPlainStaff(user)) && user.departmentId) {
    return { ...base, OR: [...mine, { departmentId: user.departmentId }] };
  }
  if (isPlainStaff(user)) return { ...base, OR: mine };
  if (user.dataScope === "ALL") return base;

  const own: Prisma.DocumentWhereInput[] = [
    { preparerId: user.id },
    { submitterId: user.id },
    { currentHolderId: user.id },
    { createdById: user.id },
    { recipient: { userId: user.id } },
    { returns: { some: { responsibleId: user.id } } },
  ];

  if (user.dataScope === "DEPARTMENT" && user.departmentId) {
    own.push({ departmentId: user.departmentId }, { currentDepartmentId: user.departmentId });
  }
  if (user.dataScope === "PROJECT" && user.projectIds.length) {
    own.push({ projectId: { in: user.projectIds } });
  }
  return { ...base, OR: own };
}

type DocLike = {
  preparerId: string;
  submitterId: string | null;
  currentHolderId: string | null;
  createdById: string;
  departmentId: string;
  projectId: string | null;
  recipient?: { userId: string | null } | null;
};

/**
 * Quyền chỉnh sửa / xử lý một hồ sơ cụ thể (sau khi đã qua bộ lọc phạm vi xem).
 * - ADMIN: toàn quyền
 * - MANAGER: mọi hồ sơ trong phạm vi được xem
 * - STAFF (Nhân viên, Phụ trách liên quan, Quản lý phòng ban, Ban kiểm soát): chỉ hồ sơ do mình lập / tạo;
 *   việc xác nhận giai đoạn và trả hồ sơ theo thẩm quyền duyệt (approval.ts), không cần quyền sửa
 * - VIEWER: không
 */
export function canModifyDocument(user: CurrentUser, d: DocLike) {
  if (user.role === "ADMIN" || user.role === "MANAGER") return true;
  if (user.role === "VIEWER") return false;
  return d.preparerId === user.id || d.createdById === user.id;
}
