// =============================================================
//  THẨM QUYỀN XÁC NHẬN GIAI ĐOẠN
//  - Trình Phụ trách liên quan  -> Phụ trách liên quan cùng phòng ban (cùng khối với người lập) xác nhận "Đã kiểm tra"
//  - Quản lý phòng ban ký duyệt -> Quản lý phòng ban của phòng ban trình ký "Phê duyệt"
//  - Ban kiểm soát              -> Thành viên Ban kiểm soát "Kiểm duyệt" hoặc "Trả về" (kèm nhóm lỗi)
//  - Chờ Lãnh đạo ký                 -> Thành viên Ban kiểm soát xác nhận "Lãnh đạo đã ký"
//  Thành viên Ban kiểm soát = người dùng thuộc phòng ban có mã BKS.
//  Quản trị viên được xác nhận thay khi cần.
//  Chế độ "Người lập tự xác nhận", chọn riêng cho từng phòng ban trình ký (Quản trị → Cấu hình),
//  người có thẩm quyền vẫn xác nhận được như cũ:
//  - "1": người lập bấm xác nhận thay ở 2 giai đoạn Phụ trách liên quan và Quản lý phòng ban
//  - "2": người lập bấm xác nhận thay ở tất cả các giai đoạn, gồm Ban kiểm soát (kiểm duyệt / trả về kèm nội dung) và Lãnh đạo đã ký
//  - "3": in xong chỉ người lập bấm "Đã chuyển BKS" (bỏ qua Phụ trách liên quan, Quản lý phòng ban)
//  Đổi trạng thái (không bắt buộc lý do):
//  - Người tạo hồ sơ (người lập / người tạo hộ): chỉ lùi bước trước khi tới Ban kiểm soát (QLPB ký duyệt -> Trình PTLQ)
//  - Ban kiểm soát: đổi trong phạm vi "BKS đã kiểm duyệt" (Chờ Lãnh đạo ký) và "Lãnh đạo đã ký"
// =============================================================
import type { Prisma } from "@prisma/client";
import { STATUS, TO_BKS, waitsToBks } from "@/lib/constants";
import { can, type RoleName } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";

export const BKS_DEPARTMENT_CODE = "BKS";

export type Approver = {
  id: string;
  role: string;
  departmentId: string | null;
  divisionId: string | null;
  isRelatedPerson: boolean;
  isDeptManager: boolean;
  isBks: boolean;
};

/** Hồ sơ cần cho việc xét thẩm quyền: trạng thái, phòng ban trình ký (và chế độ xác nhận của phòng), người lập và khối của người lập */
export type ApprovalDoc = { statusCode: string; departmentId: string; preparerDivisionId: string | null; preparerId?: string; preparerConfirmMode?: string };

/** Giai đoạn người lập được xác nhận thay theo chế độ: "1" PTLQ + QLPB, "2" tất cả */
const PREPARER_STAGES: Record<string, string[]> = {
  "1": [STATUS.STAGE_CHECK, STATUS.STAGE_MANAGER],
  "2": [STATUS.STAGE_CHECK, STATUS.STAGE_MANAGER, STATUS.STAGE_BKS, STATUS.STAGE_CEO],
  "3": [STATUS.STAGE_CHECK],
};
/** Người này là người lập và chế độ của phòng ban cho phép người lập xác nhận thay ở giai đoạn này */
const byPreparerMode = (a: Approver, d: ApprovalDoc, stage: string) =>
  d.preparerId === a.id && (PREPARER_STAGES[d.preparerConfirmMode ?? "0"] ?? []).includes(stage);

type DbClient = Prisma.TransactionClient | typeof prisma;

export async function loadApprover(db: DbClient, userId: string): Promise<Approver> {
  const u = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, role: true, departmentId: true, divisionId: true, isRelatedPerson: true, isDeptManager: true, department: { select: { code: true } } },
  });
  return { ...u, isBks: u.department?.code === BKS_DEPARTMENT_CODE };
}

/** Người đang được chờ xác nhận ở từng giai đoạn */
export const WAITING_FOR: Record<string, string> = {
  [STATUS.STAGE_CHECK]: "Phụ trách liên quan",
  [STATUS.STAGE_MANAGER]: "Quản lý phòng ban",
  [STATUS.STAGE_BKS]: "Ban kiểm soát",
  [STATUS.STAGE_CEO]: "Ban kiểm soát (xác nhận Lãnh đạo đã ký)",
};

export function canConfirm(a: Approver, d: ApprovalDoc) {
  if (!WAITING_FOR[d.statusCode]) return false;
  if (a.role === "ADMIN") return true;
  if (byPreparerMode(a, d, d.statusCode)) return true;
  if (waitsToBks(d.preparerConfirmMode, d.statusCode)) return false; // chế độ "3": chỉ người lập chuyển Ban kiểm soát
  switch (d.statusCode) {
    case STATUS.STAGE_CHECK:
      return a.isRelatedPerson && a.departmentId === d.departmentId && (!d.preparerDivisionId || a.divisionId === d.preparerDivisionId);
    case STATUS.STAGE_MANAGER:
      return a.isDeptManager && a.departmentId === d.departmentId;
    default:
      return a.isBks;
  }
}

/** Người dùng có thẩm quyền xác nhận giai đoạn hồ sơ đang chờ (cùng quy tắc với canConfirm, không gồm Quản trị viên) */
export function approverUserWhere(d: ApprovalDoc): Prisma.UserWhereInput | null {
  const base = { active: true, deletedAt: null };
  if (waitsToBks(d.preparerConfirmMode, d.statusCode)) return null; // chế độ "3": chờ người lập, không nhắc Phụ trách liên quan
  switch (d.statusCode) {
    case STATUS.STAGE_CHECK:
      return { ...base, isRelatedPerson: true, departmentId: d.departmentId, ...(d.preparerDivisionId ? { divisionId: d.preparerDivisionId } : {}) };
    case STATUS.STAGE_MANAGER:
      return { ...base, isDeptManager: true, departmentId: d.departmentId };
    case STATUS.STAGE_BKS:
    case STATUS.STAGE_CEO:
      return { ...base, department: { code: BKS_DEPARTMENT_CODE } };
    default:
      return null;
  }
}

/** Chỉ Ban kiểm soát được trả hồ sơ, khi hồ sơ đang ở giai đoạn Ban kiểm soát (phòng ban chế độ "2": người lập ghi nhận thay) */
export function canReturn(a: Approver, d: ApprovalDoc) {
  return d.statusCode === STATUS.STAGE_BKS && (a.role === "ADMIN" || a.isBks || byPreparerMode(a, d, STATUS.STAGE_BKS));
}

/** Trạng thái người này được đổi hồ sơ sang (Đổi trạng thái, không bắt buộc lý do) */
export function stageChangeTargets(a: Approver, d: ApprovalDoc & { createdById?: string | null }): string[] {
  // Người tạo: chỉ lùi bước trước Ban kiểm soát; tiến thì bấm xác nhận như bình thường
  if ((a.id === d.preparerId || a.id === d.createdById) && d.statusCode === STATUS.STAGE_MANAGER) return [STATUS.STAGE_CHECK];
  // Ban kiểm soát (hoặc người lập ở phòng ban chế độ "2" - xác nhận thay Ban kiểm soát)
  if (a.isBks || (a.id === d.preparerId && d.preparerConfirmMode === "2")) {
    if (d.statusCode === STATUS.STAGE_BKS) return [STATUS.STAGE_CEO, STATUS.CEO_SIGNED];
    if (d.statusCode === STATUS.STAGE_CEO) return [STATUS.CEO_SIGNED];
    if (d.statusCode === STATUS.CEO_SIGNED) return [STATUS.STAGE_CEO];
  }
  return [];
}

/** Thẩm quyền của người dùng trên hồ sơ: đang chờ ai, được xác nhận / trả về / đổi trạng thái sang đâu */
export async function approvalFor(
  user: { id: string; role: RoleName },
  doc: { departmentId: string; preparerId: string; createdById: string | null; status: { code: string }; department: { preparerConfirmMode: string } },
) {
  const process = can(user.role, "document.process");
  const [approver, prep] = await Promise.all([
    loadApprover(prisma, user.id),
    prisma.user.findUnique({ where: { id: doc.preparerId }, select: { divisionId: true } }),
  ]);
  const ad: ApprovalDoc = { statusCode: doc.status.code, departmentId: doc.departmentId, preparerDivisionId: prep?.divisionId ?? null, preparerId: doc.preparerId, preparerConfirmMode: doc.department.preparerConfirmMode };
  const toBks = waitsToBks(ad.preparerConfirmMode, ad.statusCode);
  return {
    waitingFor: toBks ? TO_BKS.who : WAITING_FOR[doc.status.code] ?? null,
    /** Chế độ "3": hồ sơ đang chờ người lập bấm Đã chuyển BKS */
    toBks,
    canConfirm: process && canConfirm(approver, ad),
    canReturn: process && canReturn(approver, ad),
    // Quản trị viên / Quản lý dùng Đổi trạng thái ngoài luồng (mọi trạng thái, bắt buộc lý do)
    stageTargets: process && !can(user.role, "document.forceStatus") ? stageChangeTargets(approver, { ...ad, createdById: doc.createdById }) : [],
  };
}

/** Điều kiện Prisma: hồ sơ đang chờ người này xác nhận */
export function pendingForWhere(a: Approver): Prisma.DocumentWhereInput {
  const or: Prisma.DocumentWhereInput[] = [];
  if (a.isRelatedPerson && a.departmentId) {
    or.push({
      status: { code: STATUS.STAGE_CHECK },
      departmentId: a.departmentId,
      department: { preparerConfirmMode: { not: "3" } },
      ...(a.divisionId ? { preparer: { OR: [{ divisionId: a.divisionId }, { divisionId: null }] } } : { preparer: { divisionId: null } }),
    });
  }
  if (a.isDeptManager && a.departmentId) or.push({ status: { code: STATUS.STAGE_MANAGER }, departmentId: a.departmentId });
  if (a.isBks) or.push({ status: { code: { in: [STATUS.STAGE_BKS, STATUS.STAGE_CEO] } } });
  // Hồ sơ do người này lập, ở giai đoạn mà chế độ của phòng ban trình ký cho người lập xác nhận thay
  for (const [mode, stages] of Object.entries(PREPARER_STAGES)) {
    or.push({ preparerId: a.id, department: { preparerConfirmMode: mode }, status: { code: { in: stages } } });
  }
  return or.length ? { OR: or } : { id: "__none__" };
}
