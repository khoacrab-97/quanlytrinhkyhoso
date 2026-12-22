// =============================================================
//  ENGINE NGHIỆP VỤ TRÌNH KÝ
//  Mọi thay đổi trạng thái hồ sơ đều đi qua đây để đảm bảo:
//  - Lịch sử trạng thái, lần trình, lần trả, bước luân chuyển được GHI THÊM (không ghi đè)
//  - Số liệu tổng hợp (submissionCount, returnCount) nhất quán trong cùng transaction
//  - Nhật ký hệ thống + thông báo được tạo tự động
// =============================================================
import { z } from "zod";
import type { ActivityType, DocumentStatus, Prisma, StatusCategory } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { NO_WITHDRAW_STAGES, noWithdrawMessage, STAGES, STATUS, stageIndex, TO_BKS, waitsToBks } from "@/lib/constants";
import { audit, notify } from "./audit";
import { approverUserWhere, canConfirm, canReturn, loadApprover, stageChangeTargets, WAITING_FOR } from "./approval";
import { AppErrorLite } from "./errors";

export type Actor = { id: string; role: string; departmentId: string | null; fullName?: string };
type Tx = Prisma.TransactionClient;

const optDate = z.coerce.date().optional().nullable();
const optId = z.string().min(1).optional().nullable();

export const errorItemSchema = z.object({
  categoryId: z.string().min(1, "Chọn nhóm lỗi"),
  reasonId: optId,
  customReason: z.string().max(500).optional().nullable(),
  description: z.string().max(2000).optional().nullable(),
  responsibleId: optId,
});

export const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("submit"),
    at: optDate,
    submitterId: optId,
    note: z.string().max(2000).optional().nullable(),
    /** In ký lại khi hồ sơ còn đang trình (quá hạn in lại): lần trình đang chờ được đánh dấu rút lại */
    withdrawPending: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("advance"),
    at: optDate,
    stage: z.enum([STATUS.STAGE_MANAGER, STATUS.STAGE_BKS, STATUS.STAGE_CEO, STATUS.CEO_SIGNED], { error: "Chọn giai đoạn cần xác nhận" }),
    note: z.string().max(2000).optional().nullable(),
  }),
  z.object({
    action: z.literal("return"),
    at: optDate,
    requirement: z.string().max(4000).optional().nullable(),
    responsibleId: optId,
    errors: z.array(errorItemSchema).min(1, "Phải ghi nhận ít nhất một lỗi"),
    note: z.string().max(2000).optional().nullable(),
  }),
  z.object({ action: z.literal("cancel"), at: optDate, note: z.string().min(1, "Nhập lý do hủy").max(2000) }),
  z.object({
    action: z.literal("change_status"),
    statusId: z.string().min(1),
    at: optDate,
    note: z.string().min(1, "Nhập lý do đổi trạng thái").max(2000),
  }),
  z.object({ action: z.literal("note"), at: optDate, note: z.string().min(1).max(4000) }),
  /** Đổi trạng thái theo giai đoạn (người tạo lùi bước trước Ban kiểm soát; Ban kiểm soát trong phạm vi BKS đã kiểm duyệt / Lãnh đạo đã ký), không bắt buộc lý do */
  z.object({
    action: z.literal("change_stage"),
    stage: z.enum([STATUS.STAGE_CHECK, STATUS.STAGE_CEO, STATUS.CEO_SIGNED], { error: "Chọn trạng thái mới" }),
    at: optDate,
    note: z.string().max(2000).optional().nullable(),
  }),
  /** Quản trị viên hoàn lùi hồ sơ về giai đoạn trình ký trước đó */
  z.object({ action: z.literal("step_back"), at: optDate, note: z.string().min(1, "Nhập lý do hoàn lùi").max(2000) }),
]);
export type ActionInput = z.infer<typeof actionSchema>;

/** Hành động hợp lệ theo nhóm trạng thái hiện tại */
export const ALLOWED: Record<string, StatusCategory[]> = {
  submit: ["DRAFT", "RETURNED", "REVISING"],
  advance: ["SUBMITTED", "REVIEWING"],
  return: ["REVIEWING"],
  cancel: ["DRAFT", "SUBMITTED", "REVIEWING", "RETURNED", "REVISING", "APPROVED"],
  change_status: ["DRAFT", "SUBMITTED", "REVIEWING", "RETURNED", "REVISING", "APPROVED", "COMPLETED", "CANCELLED"],
  note: ["DRAFT", "SUBMITTED", "REVIEWING", "RETURNED", "REVISING", "APPROVED", "COMPLETED", "CANCELLED"],
  step_back: ["SUBMITTED", "REVIEWING", "RETURNED", "APPROVED", "COMPLETED"],
};

/** Hoàn lùi: giai đoạn trước của từng trạng thái (BKS trả về -> quay lại Ban kiểm soát, bỏ lần trả) */
const STEP_BACK_TO: Record<string, string> = {
  [STATUS.STAGE_MANAGER]: STATUS.STAGE_CHECK,
  [STATUS.STAGE_BKS]: STATUS.STAGE_MANAGER,
  [STATUS.STAGE_CEO]: STATUS.STAGE_BKS,
  [STATUS.CEO_SIGNED]: STATUS.STAGE_CEO,
  [STATUS.BKS_RETURNED]: STATUS.STAGE_BKS,
};

/** Thao tác có hợp lệ với trạng thái hiện tại không. Chỉ Ban kiểm soát được trả hồ sơ. */
function actionFits(action: string, status: { category: StatusCategory; code: string }) {
  if (!ALLOWED[action]?.includes(status.category)) return false;
  if (action === "return") return status.code === STATUS.STAGE_BKS;
  if (action === "advance") return stageIndex(status.code) >= 0 && status.code !== STATUS.CEO_SIGNED;
  if (action === "step_back") return !!STEP_BACK_TO[status.code];
  return true;
}

export function allowedActions(status: { category: StatusCategory; code: string }) {
  return Object.keys(ALLOWED).filter((a) => actionFits(a, status));
}

async function statusByCode(tx: Tx, code: string) {
  const s = await tx.documentStatus.findUnique({ where: { code } });
  if (!s) throw new AppErrorLite(500, `Thiếu trạng thái hệ thống ${code} trong danh mục`);
  return s;
}

/** Mã hồ sơ (cũng là mã phiếu): Mã phòng - Năm - Tháng - 4 số (vd DA-2026-11-0001); số thứ tự đếm riêng theo phòng ban, mỗi tháng bắt đầu lại từ 0001 */
export function formatFormCode(deptCode: string, at: Date, seq: number) {
  // Năm/tháng theo giờ Việt Nam (tránh lệch tháng khi máy chủ chạy giờ UTC)
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).format(at).split("-");
  return `${deptCode}-${y}-${m}-${String(seq).padStart(4, "0")}`;
}

/** Sinh mã hồ sơ duy nhất theo phòng ban + tháng, an toàn khi tạo đồng thời */
export async function nextDocumentCode(tx: Tx, departmentId: string) {
  const dept = await tx.department.findUniqueOrThrow({ where: { id: departmentId }, select: { code: true } });
  const prefix = formatFormCode(dept.code, new Date(), 0).slice(0, -5); // "DA-2026-11"
  const key = `ptk-${prefix}`;
  const c = await tx.counter.upsert({ where: { key }, create: { key, value: 1 }, update: { value: { increment: 1 } } });
  return `${prefix}-${String(c.value).padStart(4, "0")}`;
}

/** Đóng bước luân chuyển đang mở và tạo bước mới */
async function addActivity(
  tx: Tx,
  data: {
    documentId: string;
    type: ActivityType;
    actorId: string;
    departmentId?: string | null;
    handlerName?: string | null;
    stepId?: string | null;
    statusId?: string | null;
    at: Date;
    expectedDueAt?: Date | null;
    content?: string | null;
    meta?: unknown;
    /** Bước tức thời (ghi chú, cập nhật) - không đóng bước đang mở */
    instant?: boolean;
  },
) {
  if (!data.instant) {
    await tx.documentActivity.updateMany({
      where: { documentId: data.documentId, endedAt: null },
      data: { endedAt: data.at },
    });
  }
  return tx.documentActivity.create({
    data: {
      documentId: data.documentId,
      type: data.type,
      actorId: data.actorId,
      departmentId: data.departmentId ?? null,
      handlerName: data.handlerName ?? null,
      stepId: data.stepId ?? null,
      statusId: data.statusId ?? null,
      startedAt: data.at,
      endedAt: data.instant ? data.at : null,
      expectedDueAt: data.expectedDueAt ?? null,
      content: data.content ?? null,
      meta: data.meta === undefined ? undefined : (JSON.parse(JSON.stringify(data.meta)) as Prisma.InputJsonValue),
    },
  });
}

async function addStatusHistory(tx: Tx, documentId: string, from: DocumentStatus | null, to: DocumentStatus, actorId: string, at: Date, note?: string | null) {
  const last = await tx.documentStatusHistory.findFirst({ where: { documentId }, orderBy: { changedAt: "desc" } });
  const durationHours = last ? Math.max(0, (at.getTime() - last.changedAt.getTime()) / 3_600_000) : null;
  await tx.documentStatusHistory.create({
    data: { documentId, fromStatusId: from?.id ?? null, toStatusId: to.id, changedById: actorId, changedAt: at, note: note ?? null, durationHours },
  });
}

function resolveAt(at: Date | null | undefined, notBefore: Date) {
  const now = new Date();
  const t = at ? new Date(at) : now;
  if (t.getTime() > now.getTime() + 5 * 60_000) throw new AppErrorLite(400, "Thời điểm thực hiện không được ở tương lai");
  if (t.getTime() < notBefore.getTime() - 86_400_000) {
    throw new AppErrorLite(400, "Thời điểm thực hiện không được trước ngày lập hồ sơ");
  }
  return t;
}

/**
 * Thực hiện một hành động nghiệp vụ trên hồ sơ.
 * Kiểm tra quyền theo phạm vi phải được thực hiện trước khi gọi hàm này.
 */
export async function performAction(documentId: string, request: ActionInput, actor: Actor, ip?: string | null) {
  return prisma.$transaction(
    async (tx) => {
      const doc = await tx.document.findFirst({
        where: { id: documentId, deletedAt: null },
        include: { status: true, department: { select: { preparerConfirmMode: true } } },
      });
      if (!doc) throw new AppErrorLite(404, "Hồ sơ không tồn tại");

      // Đổi trạng thái theo giai đoạn: kiểm tra phạm vi được đổi, rồi thực hiện như xác nhận (tiến) hoặc hoàn lùi (lùi một bước)
      let input = request;
      const changeStage = request.action === "change_stage";
      if (request.action === "change_stage") {
        const approver = await loadApprover(tx, actor.id);
        const prep = await tx.user.findUnique({ where: { id: doc.preparerId }, select: { divisionId: true, isRelatedPerson: true } });
        const ad = { statusCode: doc.status.code, departmentId: doc.departmentId, preparerDivisionId: prep?.divisionId ?? null, preparerId: doc.preparerId, preparerConfirmMode: doc.department.preparerConfirmMode, createdById: doc.createdById };
        if (!stageChangeTargets(approver, ad).includes(request.stage)) {
          throw new AppErrorLite(403, `Không được đổi hồ sơ từ "${doc.status.name}" sang trạng thái này`);
        }
        // Hồ sơ đã bỏ qua bước Phụ trách liên quan khi in nộp thì không lùi về bước đó (không ai xác nhận được)
        if (request.stage === STATUS.STAGE_CHECK) {
          const ptlq = await tx.user.count({ where: approverUserWhere({ statusCode: STATUS.STAGE_CHECK, departmentId: doc.departmentId, preparerDivisionId: prep?.divisionId ?? null })! });
          if (prep?.isRelatedPerson || ptlq === 0) throw new AppErrorLite(409, "Hồ sơ không qua bước Phụ trách liên quan nên không lùi về bước này được");
        }
        input = stageIndex(request.stage) > stageIndex(doc.status.code)
          ? { action: "advance", stage: request.stage as "STAGE_CEO" | "CEO_SIGNED", at: request.at, note: request.note }
          : { action: "step_back", at: request.at, note: request.note ?? "" };
      }

      const replacing = input.action === "submit" && !!input.withdrawPending && ["SUBMITTED", "REVIEWING"].includes(doc.status.category);
      // Đang ở Ban kiểm soát / chờ Lãnh đạo ký: không được rút về để trình lại
      if (replacing && NO_WITHDRAW_STAGES.includes(doc.status.code) && actor.role !== "ADMIN") {
        throw new AppErrorLite(409, noWithdrawMessage(doc.status.name));
      }
      // Lãnh đạo đã ký, in phiếu trình ký lại (yếu tố khách quan): hồ sơ mở lại, trình lần tiếp theo
      const resigning = input.action === "submit" && !!input.withdrawPending && doc.status.code === STATUS.CEO_SIGNED;
      if (!actionFits(input.action, doc.status) && !replacing && !resigning) {
        throw new AppErrorLite(409, input.action === "return"
          ? "Chỉ ghi nhận trả về khi hồ sơ đang ở giai đoạn Ban kiểm soát"
          : `Không thể thực hiện thao tác này khi hồ sơ đang ở trạng thái "${doc.status.name}"`);
      }
      if (input.action === "step_back" && !changeStage && actor.role !== "ADMIN") throw new AppErrorLite(403, "Chỉ Quản trị viên được hoàn lùi bước trình ký");
      if (input.action === "change_status" && !["ADMIN", "MANAGER"].includes(actor.role)) {
        throw new AppErrorLite(403, "Chỉ Quản trị viên / Quản lý được đổi trạng thái ngoài luồng chuẩn");
      }

      // Thẩm quyền: Phụ trách liên quan / Quản lý phòng ban / Ban kiểm soát xác nhận giai đoạn của mình
      let byPreparer = false; // người lập xác nhận / trả về thay (chế độ người lập tự xác nhận)
      const toBks = waitsToBks(doc.department.preparerConfirmMode, doc.status.code); // chế độ "3": người lập bấm Đã chuyển BKS
      if ((input.action === "advance" || input.action === "return") && !changeStage) {
        const approver = await loadApprover(tx, actor.id);
        const prep = await tx.user.findUnique({ where: { id: doc.preparerId }, select: { divisionId: true } });
        const ad = { statusCode: doc.status.code, departmentId: doc.departmentId, preparerDivisionId: prep?.divisionId ?? null, preparerId: doc.preparerId, preparerConfirmMode: doc.department.preparerConfirmMode };
        const allowed = input.action === "advance" ? canConfirm : canReturn;
        byPreparer = allowed(approver, ad) && !allowed(approver, { ...ad, preparerConfirmMode: "0" });
        if (input.action === "advance" && !canConfirm(approver, ad)) {
          throw new AppErrorLite(403, toBks ? `Chỉ người lập được bấm ${TO_BKS.label}` : `Chỉ ${WAITING_FOR[doc.status.code] ?? "người có thẩm quyền"} được xác nhận giai đoạn này`);
        }
        if (input.action === "return" && !canReturn(approver, ad)) throw new AppErrorLite(403, "Chỉ Ban kiểm soát được trả hồ sơ");
        // Mỗi người xác nhận đúng giai đoạn của mình; chỉ Quản trị viên được xác nhận vượt giai đoạn (vd nhập dữ liệu cũ)
        if (input.action === "advance" && toBks && input.stage !== STATUS.STAGE_BKS) throw new AppErrorLite(400, `Hồ sơ chờ ${TO_BKS.label}: chỉ chuyển sang Ban kiểm soát`);
        if (input.action === "advance" && !toBks && approver.role !== "ADMIN" && stageIndex(input.stage) !== stageIndex(doc.status.code) + 1) {
          throw new AppErrorLite(400, "Chỉ xác nhận giai đoạn kế tiếp của hồ sơ");
        }
      }
      // Ban kiểm soát kiểm duyệt thì ghi nhận luôn Lãnh đạo đã ký (không còn bước xác nhận Lãnh đạo ký riêng)
      if (input.action === "advance" && !changeStage && doc.status.code === STATUS.STAGE_BKS && input.stage === STATUS.STAGE_CEO) {
        input = { ...input, stage: STATUS.CEO_SIGNED };
      }

      const at = resolveAt(input.at, doc.preparedDate);
      let newStatus: DocumentStatus | null = null;
      const docUpdate: Prisma.DocumentUncheckedUpdateInput = { lastActivityAt: at };
      let summary = "";

      switch (input.action) {
        case "submit": {
          const isResubmit = doc.submissionCount > 0;
          if (replacing || resigning) {
            await tx.documentSubmission.updateMany({ where: { documentId: doc.id, result: "PENDING" }, data: { result: "WITHDRAWN", resultAt: at } });
          }
          const round = doc.submissionCount + 1;
          const submitterId = input.submitterId ?? doc.submitterId ?? actor.id;
          await tx.documentSubmission.create({
            data: { documentId: doc.id, round, submittedAt: at, submittedById: submitterId, note: input.note ?? null },
          });

          if (isResubmit) {
            // Đóng các lần trả chưa đóng: coi như đã khắc phục tại thời điểm in ký lại
            const open = await tx.documentReturn.findMany({ where: { documentId: doc.id, fixStatus: { not: "CLOSED" } } });
            for (const r of open) {
              await tx.documentReturn.update({ where: { id: r.id }, data: { fixStatus: "CLOSED", fixedAt: r.fixedAt ?? at } });
              await tx.documentError.updateMany({ where: { returnId: r.id, resolved: false }, data: { resolved: true, resolvedAt: r.fixedAt ?? at } });
            }
          }

          newStatus = await statusByCode(tx, STATUS.STAGE_CHECK);
          // Chế độ "3": dừng chờ người lập bấm Đã chuyển BKS (trong lúc chờ vẫn in lại / trình ký lại được), không qua PTLQ
          const firstStep = doc.department.preparerConfirmMode === "3" ? TO_BKS.waiting : STAGES[0].label;
          Object.assign(docUpdate, {
            submissionCount: round,
            firstSubmittedAt: doc.firstSubmittedAt ?? at,
            lastSubmittedAt: at,
            submitterId,
            currentStepId: null,
            currentHolderId: null,
            currentDepartmentId: doc.departmentId,
            currentHolderNote: firstStep,
            // Hồ sơ đã ký mở lại: ngày ký / hoàn thành ghi lại khi Lãnh đạo ký lần này (lần ký trước còn trong lịch sử các lần trình)
            ...(resigning ? { approvedAt: null, completedAt: null } : {}),
          });
          summary = `${isResubmit ? "In ký lại" : "In phiếu"} - nộp trình lần ${round} → ${firstStep}`;
          await addActivity(tx, {
            documentId: doc.id, type: isResubmit ? "RESUBMIT" : "SUBMIT", actorId: actor.id, departmentId: doc.departmentId,
            handlerName: firstStep, statusId: newStatus.id, at,
            content: [summary, input.note].filter(Boolean).join(". "), meta: { stage: STATUS.STAGE_CHECK, round },
          });
          if (doc.department.preparerConfirmMode === "3") break;
          // Bỏ qua bước Phụ trách liên quan, chuyển thẳng Quản lý phòng ban khi:
          // - người lập là Phụ trách liên quan (không cần ký ô Phụ trách liên quan), hoặc
          // - phòng ban (khối của người lập) không có ai giữ vai trò Phụ trách liên quan
          const preparer = await tx.user.findUnique({ where: { id: doc.preparerId }, select: { isRelatedPerson: true, divisionId: true } });
          const noRelated = !preparer?.isRelatedPerson
            && (await tx.user.count({ where: approverUserWhere({ statusCode: STATUS.STAGE_CHECK, departmentId: doc.departmentId, preparerDivisionId: preparer?.divisionId ?? null })! })) === 0;
          if (preparer?.isRelatedPerson || noRelated) {
            const why = noRelated ? "phòng ban không có Phụ trách liên quan" : "người lập là Phụ trách liên quan";
            newStatus = await statusByCode(tx, STATUS.STAGE_MANAGER);
            await addActivity(tx, {
              documentId: doc.id, type: "FORWARD", actorId: actor.id, departmentId: doc.departmentId,
              handlerName: STAGES[1].done, statusId: newStatus.id, at,
              content: `${STAGES[1].done} (${why})`, meta: { stage: STATUS.STAGE_MANAGER, round },
            });
            summary += ` → ${STAGES[1].label} (${why})`;
            docUpdate.currentHolderNote = STAGES[1].label;
          }
          break;
        }

        case "advance": {
          // Chế độ "3": người lập bấm Đã chuyển BKS -> Ban kiểm soát. Ghi là đổi trạng thái, không ghi mốc
          // Đã kiểm tra / Đã phê duyệt của PTLQ, QLPB vì không ai xác nhận các bước này
          if (toBks) {
            newStatus = await statusByCode(tx, STATUS.STAGE_BKS);
            summary = `${TO_BKS.done} (bỏ qua Phụ trách liên quan, Quản lý phòng ban)`;
            await addActivity(tx, {
              documentId: doc.id, type: "STATUS_CHANGE", actorId: actor.id, departmentId: doc.departmentId,
              handlerName: STAGES[2].label, statusId: newStatus.id, at,
              content: [summary, input.note].filter(Boolean).join(". "), meta: { stage: STATUS.STAGE_BKS, round: doc.submissionCount },
            });
            docUpdate.currentHolderNote = STAGES[2].label;
            break;
          }
          const cur = stageIndex(doc.status.code);
          const target = stageIndex(input.stage);
          if (target <= cur) throw new AppErrorLite(400, "Chỉ xác nhận được giai đoạn sau giai đoạn hiện tại");
          // Xác nhận vượt nhiều giai đoạn: mỗi giai đoạn vẫn có một mốc (cùng thời điểm xác nhận)
          for (let i = cur + 1; i <= target; i++) {
            const st = await statusByCode(tx, STAGES[i].code);
            await addActivity(tx, {
              documentId: doc.id, type: i === STAGES.length - 1 ? "APPROVE" : "FORWARD", actorId: actor.id, departmentId: doc.departmentId,
              handlerName: STAGES[i].done, statusId: st.id, at,
              content: [STAGES[i].done, byPreparer ? "Người lập xác nhận thay" : null, changeStage ? "Đổi trạng thái" : null, i === target ? input.note : null].filter(Boolean).join(". "),
              meta: { stage: STAGES[i].code, round: doc.submissionCount },
            });
            newStatus = st;
            const news = STAGES[i].code === STATUS.STAGE_CEO ? "Ban kiểm soát đã kiểm duyệt hồ sơ" : STAGES[i].code === STATUS.CEO_SIGNED ? "Lãnh đạo đã ký hồ sơ" : null;
            if (news && i === target) {
              await notify(tx, { userIds: [doc.preparerId], type: "STAGE_DONE", title: news, message: `${doc.code} - ${doc.title}`, documentId: doc.id, excludeUserId: actor.id });
            }
          }
          summary = target - cur > 1
            ? `${STAGES[target].done} (gồm ${STAGES.slice(cur + 1, target).map((s) => s.done).join(", ")})`
            : STAGES[target].done;
          Object.assign(docUpdate, { currentHolderNote: STAGES[target].label });
          if (input.stage === STATUS.CEO_SIGNED) {
            const pending = await tx.documentSubmission.findFirst({ where: { documentId: doc.id, result: "PENDING" }, orderBy: { round: "desc" } });
            if (pending) await tx.documentSubmission.update({ where: { id: pending.id }, data: { result: "APPROVED", resultAt: at } });
            Object.assign(docUpdate, { approvedAt: at, completedAt: at });
            await tx.documentActivity.updateMany({ where: { documentId: doc.id, endedAt: null }, data: { endedAt: at } });
          }
          break;
        }

        case "return": {
          const pending = await tx.documentSubmission.findFirst({ where: { documentId: doc.id, result: "PENDING" }, orderBy: { round: "desc" } });
          if (pending) await tx.documentSubmission.update({ where: { id: pending.id }, data: { result: "RETURNED", resultAt: at } });
          const responsibleId = input.responsibleId ?? doc.preparerId;

          // Kiểm tra lỗi: nguyên nhân phải thuộc đúng nhóm; nhóm "khác" bắt buộc nhập nội dung
          for (const e of input.errors) {
            if (e.reasonId) {
              const r = await tx.errorReason.findUnique({ where: { id: e.reasonId } });
              if (!r || r.categoryId !== e.categoryId) throw new AppErrorLite(400, "Nguyên nhân lỗi không thuộc nhóm lỗi đã chọn");
            } else if (!e.customReason?.trim() && !e.description?.trim()) {
              throw new AppErrorLite(400, "Lỗi không chọn nguyên nhân có sẵn thì phải nhập nội dung lỗi cụ thể");
            }
          }

          const ret = await tx.documentReturn.create({
            data: {
              documentId: doc.id,
              submissionId: pending?.id ?? null,
              returnedAt: at,
              returnedByName: STAGES[2].label,
              receivedById: doc.preparerId,
              toDepartmentId: doc.departmentId,
              requirement: input.requirement ?? null,
              responsibleId,
              recordedById: actor.id,
              errors: {
                create: input.errors.map((e) => ({
                  categoryId: e.categoryId,
                  reasonId: e.reasonId ?? null,
                  customReason: e.customReason?.trim() || null,
                  description: e.description?.trim() || null,
                  responsibleId: e.responsibleId ?? responsibleId,
                })),
              },
            },
          });
          newStatus = await statusByCode(tx, STATUS.BKS_RETURNED);
          Object.assign(docUpdate, {
            returnCount: { increment: 1 },
            currentHolderId: doc.preparerId,
            currentDepartmentId: doc.departmentId,
            currentHolderNote: "Chờ in ký lại",
            currentStepId: null,
          });
          summary = `Ban kiểm soát trả về lần ${doc.returnCount + 1} (${input.errors.length} lỗi) - phải in ký lại`;
          await addActivity(tx, {
            documentId: doc.id, type: "RETURN", actorId: actor.id, departmentId: doc.departmentId,
            handlerName: ret.returnedByName, statusId: newStatus.id, at,
            content: [summary, byPreparer ? "Người lập ghi nhận thay" : null, input.requirement].filter(Boolean).join(". "), meta: { returnId: ret.id, stage: STATUS.BKS_RETURNED, round: doc.submissionCount },
          });
          await notify(tx, {
            userIds: [doc.preparerId, responsibleId, doc.submitterId], type: "RETURN",
            title: "Ban kiểm soát trả hồ sơ", message: `${doc.code} - ${doc.title}: ${input.requirement ?? "cần chỉnh sửa và in ký lại"}`,
            documentId: doc.id, excludeUserId: actor.id,
          });
          break;
        }

        case "cancel": {
          await tx.documentSubmission.updateMany({ where: { documentId: doc.id, result: "PENDING" }, data: { result: "WITHDRAWN", resultAt: at } });
          newStatus = await statusByCode(tx, STATUS.CANCELLED);
          Object.assign(docUpdate, { cancelledAt: at, currentHolderId: null, currentHolderNote: null });
          summary = "Hủy hồ sơ";
          await addActivity(tx, { documentId: doc.id, type: "CANCEL", actorId: actor.id, departmentId: actor.departmentId, statusId: newStatus.id, at, content: `${summary}: ${input.note}` });
          await tx.documentActivity.updateMany({ where: { documentId: doc.id, endedAt: null }, data: { endedAt: at } });
          break;
        }

        case "change_status": {
          const s = await tx.documentStatus.findUnique({ where: { id: input.statusId } });
          if (!s || !s.active) throw new AppErrorLite(400, "Trạng thái không hợp lệ");
          if (s.id === doc.statusId) throw new AppErrorLite(400, "Hồ sơ đã ở trạng thái này");
          // Về Đang soạn phiếu mà phiếu vẫn đã in (khóa, lần trình vẫn tính) thì phiếu và hồ sơ lệch nhau: dùng Hoàn về soạn phiếu
          if (s.code === STATUS.PREPARING && (await tx.signingForm.count({ where: { documentId: doc.id, status: "PRINTED" } }))) {
            throw new AppErrorLite(409, "Hồ sơ đã có phiếu in: không đổi về Đang soạn phiếu. Người tạo phiếu mở phiếu và bấm Hoàn về soạn phiếu (khi hồ sơ chưa tới Ban kiểm soát).");
          }
          newStatus = s;
          if (s.category === "APPROVED" && !doc.approvedAt) docUpdate.approvedAt = at;
          if (s.category === "COMPLETED" && !doc.completedAt) {
            docUpdate.completedAt = at;
            if (!doc.approvedAt) docUpdate.approvedAt = at;
          }
          if (s.category === "CANCELLED") docUpdate.cancelledAt = at;
          summary = `Đổi trạng thái "${doc.status.name}" → "${s.name}"`;
          await addActivity(tx, { documentId: doc.id, type: "STATUS_CHANGE", actorId: actor.id, departmentId: actor.departmentId, statusId: s.id, at, content: `${summary}. Lý do: ${input.note}`, instant: true });
          break;
        }

        case "step_back": {
          const targetCode = STEP_BACK_TO[doc.status.code];
          if (doc.status.code === STATUS.BKS_RETURNED) {
            // Bỏ lần Ban kiểm soát trả gần nhất (kèm lỗi đã ghi nhận); lần trình đó trở lại đang chờ
            const ret = await tx.documentReturn.findFirst({ where: { documentId: doc.id }, orderBy: { returnedAt: "desc" } });
            if (ret) {
              if (ret.submissionId) await tx.documentSubmission.update({ where: { id: ret.submissionId }, data: { result: "PENDING", resultAt: null } });
              await tx.documentReturn.delete({ where: { id: ret.id } });
              docUpdate.returnCount = Math.max(0, doc.returnCount - 1);
            }
          }
          if (doc.status.code === STATUS.CEO_SIGNED) {
            // Bỏ mốc Lãnh đạo đã ký: lần trình hiện tại trở lại đang chờ
            await tx.documentSubmission.updateMany({ where: { documentId: doc.id, round: doc.submissionCount, result: "APPROVED" }, data: { result: "PENDING", resultAt: null } });
            Object.assign(docUpdate, { approvedAt: null, completedAt: null });
          }
          newStatus = await statusByCode(tx, targetCode);
          Object.assign(docUpdate, { currentHolderId: null, currentDepartmentId: doc.departmentId, currentHolderNote: STAGES[stageIndex(targetCode)].label });
          summary = `${changeStage ? "Đổi trạng thái" : "Quản trị viên hoàn lùi bước"}: "${doc.status.name}" → "${newStatus.name}"`;
          await addActivity(tx, { documentId: doc.id, type: "STATUS_CHANGE", actorId: actor.id, departmentId: actor.departmentId, statusId: newStatus.id, at, content: input.note ? `${summary}. Lý do: ${input.note}` : summary, instant: true });
          break;
        }

        case "note": {
          summary = "Ghi chú";
          await addActivity(tx, { documentId: doc.id, type: "NOTE", actorId: actor.id, departmentId: actor.departmentId, at, content: input.note, instant: true });
          break;
        }
      }

      if (newStatus && newStatus.id !== doc.statusId) {
        docUpdate.statusId = newStatus.id;
        await addStatusHistory(tx, doc.id, doc.status, newStatus, actor.id, at, [summary, "note" in input ? input.note : null].filter(Boolean).join(". "));
        // Nhắc người có thẩm quyền ở giai đoạn mới: Phụ trách liên quan / Quản lý phòng ban / Ban kiểm soát
        const prep = await tx.user.findUnique({ where: { id: doc.preparerId }, select: { divisionId: true } });
        const who = approverUserWhere({ statusCode: newStatus.code, departmentId: doc.departmentId, preparerDivisionId: prep?.divisionId ?? null, preparerConfirmMode: doc.department.preparerConfirmMode });
        if (who) {
          const users = await tx.user.findMany({ where: who, select: { id: true } });
          await notify(tx, {
            userIds: users.map((u) => u.id), type: "PENDING_APPROVAL",
            title: `Hồ sơ chờ bạn xác nhận: ${newStatus.name}`, message: `${doc.code} - ${doc.title}`,
            documentId: doc.id, excludeUserId: actor.id,
          });
        }
      }
      await tx.document.update({ where: { id: doc.id }, data: docUpdate });
      await audit({ userId: actor.id, action: `document.${request.action}`, entity: "Document", entityId: doc.id, detail: { code: doc.code, summary, input: request }, ip }, tx);
      return { ok: true, summary };
    },
    { timeout: 20_000 },
  );
}

/**
 * Hoàn về soạn phiếu: bỏ lần nộp trình gần nhất khi hồ sơ chưa tới Ban kiểm soát, như chưa in nộp.
 * Hồ sơ về trạng thái trước lúc in (Đang soạn / BKS trả về / Lãnh đạo đã ký / lần trình đang chờ trước đó), số lần trình giảm 1,
 * lần trả đã đóng khi in ký lại được mở lại. Mốc giai đoạn của lần nộp bị bỏ để theo dõi, thống kê không lệch;
 * lịch sử trạng thái + nhật ký vẫn ghi lại việc hoàn về.
 * submittedAt: lúc in của phiếu, phải trùng lần nộp gần nhất. onTx: mở khóa phiếu trong cùng giao dịch.
 */
export async function undoLastSubmission(documentId: string, submittedAt: Date, actor: Actor, onTx: (tx: Tx) => Promise<void>, ip?: string | null) {
  return prisma.$transaction(async (tx) => {
    const doc = await tx.document.findFirst({ where: { id: documentId, deletedAt: null }, include: { status: true } });
    if (!doc) throw new AppErrorLite(404, "Hồ sơ không tồn tại");
    // Đang soạn phiếu mà lần nộp từ phiếu đã in vẫn treo (trước đây Đổi trạng thái về Đang soạn): cũng hoàn về được
    const stalePreparing = doc.status.code === STATUS.PREPARING;
    if (doc.status.code !== STATUS.STAGE_CHECK && doc.status.code !== STATUS.STAGE_MANAGER && !stalePreparing) {
      throw new AppErrorLite(409, `Hồ sơ đang ở "${doc.status.name}": chỉ hoàn về soạn phiếu khi hồ sơ chưa chuyển sang Ban kiểm soát`);
    }
    const sub = await tx.documentSubmission.findFirst({ where: { documentId, round: doc.submissionCount } });
    if (!sub || sub.result !== "PENDING" || sub.submittedAt.getTime() !== submittedAt.getTime()) {
      throw new AppErrorLite(409, "Lần nộp trình hiện tại của hồ sơ không phải từ phiếu này");
    }
    const at = new Date();
    const prevSub = await tx.documentSubmission.findFirst({ where: { documentId, round: sub.round - 1 } });
    // Trạng thái trước lúc in nộp: theo lịch sử trạng thái ghi lúc nộp. Không có (nộp thay lần trình đang chờ, cùng trạng thái): giữ trạng thái; lần đầu: Đang soạn
    const hist = await tx.documentStatusHistory.findFirst({ where: { documentId, changedAt: sub.submittedAt }, orderBy: { id: "asc" }, include: { fromStatus: true } });
    const prev = hist?.fromStatus ?? (sub.round === 1 ? await statusByCode(tx, STATUS.PREPARING) : doc.status);

    await tx.documentSubmission.delete({ where: { id: sub.id } });
    // Lần trình đang chờ bị thay khi in nộp: trở lại đang chờ
    await tx.documentSubmission.updateMany({ where: { documentId, result: "WITHDRAWN", resultAt: sub.submittedAt }, data: { result: "PENDING", resultAt: null } });
    // Lần trả được đóng lúc in ký lại (các lần trả trong lần trình trước): mở lại
    if (prevSub) {
      const rets = await tx.documentReturn.findMany({ where: { documentId, fixStatus: "CLOSED", returnedAt: { gte: prevSub.submittedAt, lt: sub.submittedAt } } });
      for (const r of rets) {
        const closedNow = r.fixedAt?.getTime() === sub.submittedAt.getTime();
        await tx.documentReturn.update({ where: { id: r.id }, data: { fixStatus: closedNow ? "OPEN" : "FIXED", fixedAt: closedNow ? null : r.fixedAt } });
        await tx.documentError.updateMany({ where: { returnId: r.id, resolvedAt: sub.submittedAt }, data: { resolved: false, resolvedAt: null } });
      }
    }
    // Bỏ mốc giai đoạn của lần nộp; bước đang mở trước lúc nộp mở lại
    await tx.documentActivity.deleteMany({ where: { documentId, type: { in: ["SUBMIT", "RESUBMIT", "FORWARD", "APPROVE"] }, startedAt: { gte: sub.submittedAt } } });
    // (đã Đổi trạng thái về Đang soạn: bước hiện tại đã mở sẵn, không mở lại bước cũ)
    if (!stalePreparing) await tx.documentActivity.updateMany({ where: { documentId, endedAt: sub.submittedAt, startedAt: { lt: sub.submittedAt } }, data: { endedAt: null } });

    // Trước lúc in là Lãnh đạo đã ký: trả lại ngày ký
    const signedAt = prev.code === STATUS.CEO_SIGNED
      ? (await tx.documentStatusHistory.findFirst({ where: { documentId, toStatusId: prev.id, changedAt: { lt: sub.submittedAt } }, orderBy: { changedAt: "desc" } }))?.changedAt ?? null
      : null;
    const prevIdx = stageIndex(prev.code);
    const summary = `Hoàn về soạn phiếu: bỏ lần nộp trình ${sub.round}, "${doc.status.name}" → "${prev.name}"`;
    await addActivity(tx, { documentId, type: "STATUS_CHANGE", actorId: actor.id, departmentId: actor.departmentId, statusId: prev.id, at, content: summary, instant: true });
    if (prev.id !== doc.statusId) await addStatusHistory(tx, documentId, doc.status, prev, actor.id, at, summary);
    await tx.document.update({
      where: { id: documentId },
      data: {
        statusId: prev.id,
        submissionCount: sub.round - 1,
        lastSubmittedAt: prevSub?.submittedAt ?? null,
        firstSubmittedAt: prevSub ? doc.firstSubmittedAt : null,
        ...(signedAt ? { approvedAt: signedAt, completedAt: signedAt } : {}),
        lastActivityAt: at,
        currentHolderId: prevIdx >= 0 ? null : doc.preparerId,
        currentDepartmentId: doc.departmentId,
        currentHolderNote: prev.code === STATUS.BKS_RETURNED ? "Chờ in ký lại" : prevIdx >= 0 ? STAGES[prevIdx].label : null,
      },
    });
    await onTx(tx);
    await audit({ userId: actor.id, action: "document.undo_submit", entity: "Document", entityId: documentId, detail: { code: doc.code, summary }, ip }, tx);
    return { summary };
  }, { timeout: 20_000 });
}
