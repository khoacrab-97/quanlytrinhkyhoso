// =============================================================
//  PHIẾU TRÌNH KÝ (theo mẫu "Phiếu phê duyệt và kiểm tra")
//  - Mỗi lần trình (lần đầu / trình lại lần n) là một phiếu riêng.
//  - Phiếu ĐANG SOẠN được sửa; khi người dùng xác nhận đã in -> khóa nội dung,
//    ghi nhận 1 lần trình ký vào hồ sơ (engine workflow) và bắt đầu tính hạn in lại.
//  - Được in lại (không giới hạn thời gian) cho tới khi hồ sơ chuyển sang Ban kiểm soát; sau đó phải "Trình ký lại"
//    (bắt buộc nhập lý do, số lần tự tăng).
// =============================================================
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { audit } from "./audit";
import { AppErrorLite } from "./errors";
import { createDocument, FIELD_LABELS } from "./documents";
import { canModifyDocument, documentScopeWhere } from "./scope";
import { formatFormCode, performAction, undoLastSubmission } from "./workflow";
import { NO_WITHDRAW_STAGES, noWithdrawMessage, shownStatus, STAGES, STATUS, stageIndex } from "@/lib/constants";
import { approvalFor, BKS_DEPARTMENT_CODE } from "./approval";
import { reportOffCatalog } from "./offCatalog";
import type { CurrentUser } from "./session";

const txt = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => v || "");

/** Nội dung các ô trên phiếu (in nguyên văn) */
export const contentSchema = z.object({
  docTitle: z.string().trim().min(3, "Nhập Tên hồ sơ/Loại hồ sơ").max(500),
  projectName: z.string().trim().min(1, "Nhập Dự án / Công trình").max(300),
  partnerName: txt(300),
  submitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày trình ký không hợp lệ"),
  departmentName: txt(200),
  otherContent: txt(2000),
  preparerName: txt(100),
  relatedPersonName: txt(100),
  managerName: txt(100),
  /** Người lập là Phụ trách liên quan: ô Phụ trách liên quan để trống, không cần ký */
  noRelatedSign: z.boolean().optional(),
  /** Hồ sơ gấp: in dấu "HỒ SƠ GẤP" trên phiếu, hồ sơ có mức ưu tiên Gấp */
  urgent: z.boolean().optional(),
});
export type FormContent = z.infer<typeof contentSchema>;

const optId = z.string().min(1).optional().nullable().transform((v) => v || null);

export const createSchema = z.object({
  documentId: optId,
  /** Khi không chọn hồ sơ có sẵn -> tạo hồ sơ mới từ phiếu */
  newDocument: z
    .object({
      typeId: z.string().min(1, "Chọn loại hồ sơ"),
      /** Bỏ trống khi nhập tay tên dự án ngoài danh mục: hồ sơ lấy tên ở ô Dự án / Công trình của phiếu */
      projectId: optId,
      departmentId: z.string().min(1, "Chọn phòng ban"),
      contractorId: optId,
      recipientId: optId,
      /** Tạo giúp hộ: người lập là người được tạo hộ (bỏ trống = tạo cho cá nhân) */
      preparerId: optId,
      docNumber: z.string().trim().max(100).optional().nullable().transform((v) => v || null),
    })
    .optional()
    .nullable(),
  content: contentSchema,
  reason: z.string().trim().max(2000).optional().nullable().transform((v) => v || null),
});

export { formatFormCode };

/** Mã phiếu = mã hồ sơ; phiếu trình ký lại thêm "." + số lần 2 chữ số (vd DA-2026-11-0001.01) */
export function formCode(documentCode: string, resubmitNo: number) {
  return resubmitNo > 0 ? `${documentCode}.${String(resubmitNo).padStart(2, "0")}` : documentCode;
}

const CLOSED = ["APPROVED", "COMPLETED", "CANCELLED"];

function requireReason(resubmitNo: number, reason: string | null | undefined) {
  if (resubmitNo > 0 && (!reason || reason.trim().length < 5)) {
    throw new AppErrorLite(400, `Đây là phiếu trình lần ${resubmitNo + 1}: bắt buộc nhập lý do trình lại (tối thiểu 5 ký tự)`);
  }
}

async function loadDocForForm(user: CurrentUser, documentId: string) {
  const doc = await prisma.document.findFirst({
    where: { AND: [{ id: documentId }, documentScopeWhere(user)] },
    include: { status: true, recipient: true, signingForms: { where: { status: "DRAFT" }, select: { id: true } } },
  });
  if (!doc) throw new AppErrorLite(404, "Hồ sơ không tồn tại hoặc bạn không có quyền truy cập");
  if (!canModifyDocument(user, doc)) throw new AppErrorLite(403, "Bạn không có quyền lập phiếu trình ký cho hồ sơ này");
  if (CLOSED.includes(doc.status.category)) throw new AppErrorLite(409, `Hồ sơ đang ở trạng thái "${doc.status.name}", không thể trình ký`);
  if (NO_WITHDRAW_STAGES.includes(doc.status.code)) throw new AppErrorLite(409, noWithdrawMessage(doc.status.name));
  if (doc.signingForms.length) throw new AppErrorLite(409, "Hồ sơ đang có một phiếu chưa in. Hãy mở phiếu đó để sửa / in.");
  return doc;
}

const sameName = (a: string | null | undefined, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Lưu phiếu đang soạn: hồ sơ theo phiếu (Tên hồ sơ, Dự án / Công trình, CĐT / NCC, Hồ sơ gấp) để mục Phiếu trình ký và Theo dõi / Quản lý hồ sơ không lệch.
 * Tên khớp danh mục thì gắn mục danh mục (giữ mục đang gắn nếu cùng tên; nhiều mục trùng tên thì giữ tên nhập tay), không khớp thì lưu tên nhập tay.
 */
async function syncDocumentFromForm(documentId: string, content: FormContent, user: CurrentUser, ip?: string | null) {
  const doc = await prisma.document.findUniqueOrThrow({ where: { id: documentId }, include: { project: { select: { name: true } }, contractor: { select: { name: true } } } });
  const pick = <T extends { id: string; name: string }>(rows: T[], name: string, curId: string | null) => {
    const hits = rows.filter((r) => sameName(r.name, name));
    return hits.find((h) => h.id === curId) ?? (hits.length === 1 ? hits[0] : null);
  };
  const data: Prisma.DocumentUncheckedUpdateInput = {};
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const title = content.docTitle.trim();
  if (title && title !== doc.title) { data.title = title; changes.title = { from: doc.title, to: title }; }
  const projectName = content.projectName.trim();
  if (projectName && !sameName(doc.project?.name ?? doc.projectText, projectName)) {
    const p = pick(await prisma.project.findMany({ select: { id: true, name: true } }), projectName, doc.projectId);
    Object.assign(data, { projectId: p?.id ?? null, projectText: p ? null : projectName });
    changes.projectId = { from: doc.project?.name ?? doc.projectText, to: p?.name ?? projectName };
  }
  const partnerName = content.partnerName.trim();
  if (!sameName(doc.contractor?.name ?? doc.contractorText, partnerName)) {
    const c = partnerName ? pick(await prisma.contractor.findMany({ select: { id: true, name: true } }), partnerName, doc.contractorId) : null;
    Object.assign(data, { contractorId: c?.id ?? null, contractorText: c || !partnerName ? null : partnerName });
    changes.contractorId = { from: doc.contractor?.name ?? doc.contractorText, to: c?.name ?? (partnerName || null) };
  }
  // Phiếu cũ chưa có ô Hồ sơ gấp (undefined): giữ nguyên mức ưu tiên của hồ sơ
  if (content.urgent !== undefined && content.urgent !== (doc.priority === 1)) {
    data.priority = content.urgent ? 1 : 2;
    changes.priority = { from: doc.priority, to: data.priority };
  }
  if (!Object.keys(changes).length) return;
  await prisma.$transaction(async (tx) => {
    await tx.document.update({ where: { id: documentId }, data });
    await tx.documentActivity.create({
      data: {
        documentId, type: "UPDATE", actorId: user.id, departmentId: user.departmentId, startedAt: new Date(), endedAt: new Date(),
        content: `Cập nhật theo phiếu trình ký: ${Object.keys(changes).map((k) => FIELD_LABELS[k] ?? k).join(", ")}`,
        meta: JSON.parse(JSON.stringify(changes)),
      },
    });
    await audit({ userId: user.id, action: "document.sync_from_form", entity: "Document", entityId: documentId, detail: changes, ip }, tx);
  });
}

/** Tạo phiếu (đang soạn). Số lần trình lại = số lần hồ sơ đã được trình. */
export async function createForm(input: z.infer<typeof createSchema>, user: CurrentUser, ip?: string | null) {
  if (user.approvalRole === "BKS") throw new AppErrorLite(403, "Ban kiểm soát không tham gia lập phiếu trình ký");
  let documentId = input.documentId;
  if (!documentId) {
    if (!input.newDocument) throw new AppErrorLite(400, "Chọn hồ sơ có sẵn hoặc nhập thông tin để tạo hồ sơ mới");
    const nd = input.newDocument;
    // Phòng ban trình ký = phòng ban của người lập; chỉ Quản trị viên được chọn phòng ban khác
    let departmentId = user.role === "ADMIN" || !user.departmentId ? nd.departmentId : user.departmentId;
    let preparerId = user.id;
    // Tạo giúp hộ: chỉ người cùng phòng ban (Quản trị viên chọn được mọi người); phòng ban theo người được tạo hộ
    if (nd.preparerId && nd.preparerId !== user.id) {
      const p = await prisma.user.findFirst({ where: { id: nd.preparerId, active: true, deletedAt: null }, select: { id: true, departmentId: true, isDeptManager: true, department: { select: { code: true } } } });
      if (!p?.departmentId) throw new AppErrorLite(400, "Người được tạo hộ không tồn tại hoặc chưa có phòng ban");
      if (user.role !== "ADMIN" && p.departmentId !== user.departmentId) throw new AppErrorLite(403, "Chỉ được tạo hộ người cùng phòng ban");
      if (p.isDeptManager) throw new AppErrorLite(400, "Không tạo hộ cho Quản lý phòng ban");
      if (p.department?.code === BKS_DEPARTMENT_CODE) throw new AppErrorLite(400, "Ban kiểm soát không tham gia lập phiếu trình ký");
      preparerId = p.id;
      departmentId = p.departmentId;
    }
    if (nd.contractorId && nd.projectId) {
      const partners = await prisma.projectPartner.findMany({ where: { projectId: nd.projectId }, select: { contractorId: true } });
      const project = await prisma.project.findUnique({ where: { id: nd.projectId }, select: { investorId: true } });
      const partner = await prisma.contractor.findUnique({ where: { id: nd.contractorId }, select: { kind: true } });
      // Hợp lệ: Chủ đầu tư của dự án, đối tác đã gắn với dự án, hoặc NCC / thầu phụ bất kỳ trong danh mục
      // (không chọn Chủ đầu tư của dự án khác)
      if (partner?.kind === "INVESTOR" && partners.length + (project?.investorId ? 1 : 0) > 0
        && nd.contractorId !== project?.investorId && !partners.some((x) => x.contractorId === nd.contractorId)) {
        throw new AppErrorLite(400, "Chủ đầu tư đã chọn không phải Chủ đầu tư của dự án này");
      }
    }
    const doc = await createDocument(
      {
        docNumber: nd.docNumber, title: input.content.docTitle, typeId: nd.typeId, projectId: nd.projectId, projectText: nd.projectId ? null : input.content.projectName, contractorId: nd.contractorId,
        contractorText: nd.contractorId ? null : input.content.partnerName || null,
        departmentId, preparerId, submitterId: preparerId, recipientId: nd.recipientId,
        preparedDate: new Date(), priority: input.content.urgent ? 1 : 2, notes: null, customFields: null, readyToSubmit: true,
      },
      user,
      { ip },
    );
    documentId = doc.id;
  }
  const doc = await loadDocForForm(user, documentId);
  const resubmitNo = doc.submissionCount;
  requireReason(resubmitNo, input.reason);
  const form = await prisma.signingForm.create({
    data: {
      code: formCode(doc.code, resubmitNo), documentId: doc.id, resubmitNo, resubmitReason: resubmitNo > 0 ? input.reason : null,
      content: input.content, createdById: user.id,
    },
  });
  await audit({ userId: user.id, action: "form.create", entity: "SigningForm", entityId: form.id, detail: { code: form.code, document: doc.code, resubmitNo }, ip });
  // Phiếu cho hồ sơ có sẵn: nội dung phiếu sửa được, hồ sơ cập nhật theo
  if (input.documentId) await syncDocumentFromForm(doc.id, input.content, user, ip);
  // Tên dự án / CĐT / NCC gõ trên phiếu (kể cả phiếu của hồ sơ đã có) chưa có trong danh mục: ghi nhận, báo Quản trị viên
  await reportOffCatalog(prisma, doc, { project: input.content.projectName, contractor: input.content.partnerName });
  return form;
}

async function loadForm(user: CurrentUser, id: string) {
  const form = await prisma.signingForm.findFirst({
    where: { id, document: documentScopeWhere(user) },
    include: { document: { include: { status: true, recipient: true, department: { select: { preparerConfirmMode: true } } } } },
  });
  if (!form) throw new AppErrorLite(404, "Phiếu trình ký không tồn tại hoặc bạn không có quyền truy cập");
  return form;
}

function canHandle(user: CurrentUser, form: Awaited<ReturnType<typeof loadForm>>) {
  return user.role !== "VIEWER" && (form.createdById === user.id || canModifyDocument(user, form.document));
}

/** Trạng thái quyền thao tác của phiếu tại thời điểm hiện tại (giờ server là chuẩn) */
export async function formState(user: CurrentUser, form: Awaited<ReturnType<typeof loadForm>>) {
  const latest = await prisma.signingForm.findFirst({ where: { documentId: form.documentId }, orderBy: { resubmitNo: "desc" }, select: { id: true } });
  const handle = canHandle(user, form);
  const closed = CLOSED.includes(form.document.status.category);
  const returned = form.document.status.category === "RETURNED";
  const atBks = NO_WITHDRAW_STAGES.includes(form.document.status.code);
  // Lãnh đạo đã ký mà phải ký lại vì yếu tố khách quan (vd khách hàng điều chỉnh): vẫn trình ký lại được, không tính lỗi
  const signed = form.document.status.code === STATUS.CEO_SIGNED;
  return {
    canEdit: handle && form.status === "DRAFT",
    // Phiếu đã in: chỉ được cập nhật ô Nội dung khác (quản lý kiểm tra bổ sung), khi hồ sơ chưa kết thúc
    canEditOther: handle && form.status === "PRINTED" && !closed,
    canPrint: handle && form.status === "DRAFT" && (!closed || signed) && !atBks,
    // Ban kiểm soát đã trả về thì không in lại bản cũ: bắt buộc In ký lại (phiếu mới, có lý do)
    // In lại phiếu mới nhất khi hồ sơ chưa chuyển sang Ban kiểm soát (đang chờ Phụ trách liên quan / Quản lý phòng ban)
    canReprint: handle && form.status === "PRINTED" && latest?.id === form.id && !returned && !closed && !atBks,
    // Đang ở Ban kiểm soát hoặc chờ Lãnh đạo ký: người lập chưa được trình ký lại (chỉ khi BKS trả về hoặc Lãnh đạo đã ký)
    canResubmit: handle && form.status === "PRINTED" && latest?.id === form.id && (!closed || signed) && !atBks,
    nextResubmitNo: form.document.submissionCount,
    // Người tạo phiếu hoàn về soạn phiếu (sửa nội dung) khi hồ sơ chưa tới Ban kiểm soát; lần nộp hiện tại phải từ phiếu này
    canUnprint: form.createdById === user.id && user.role !== "VIEWER" && form.status === "PRINTED" && latest?.id === form.id
      && ([STATUS.STAGE_CHECK, STATUS.STAGE_MANAGER, STATUS.PREPARING] as string[]).includes(form.document.status.code)
      && !!form.printedAt && form.printedAt.getTime() === form.document.lastSubmittedAt?.getTime(),
    isLatest: latest?.id === form.id,
    bksReturned: returned,
    signed,
    /** Đang ở Ban kiểm soát hoặc chờ Lãnh đạo ký */
    atBks,
  };
}

export async function getForm(user: CurrentUser, id: string) {
  const form = await loadForm(user, id);
  const [full, state, versions] = await Promise.all([
    prisma.signingForm.findUniqueOrThrow({
      where: { id },
      include: {
        createdBy: { select: { id: true, fullName: true } },
        prints: { orderBy: { printedAt: "asc" }, include: { printedBy: { select: { fullName: true } } } },
        document: { select: { id: true, code: true, title: true, submissionCount: true, returnCount: true, status: { select: { code: true, name: true, color: true, category: true } } } },
      },
    }),
    formState(user, form),
    prisma.signingForm.findMany({ where: { documentId: form.documentId }, orderBy: { resubmitNo: "asc" }, select: { id: true, code: true, resubmitNo: true, status: true, printedAt: true, printCount: true } }),
  ]);
  const shownForm = { ...full, document: { ...full.document, status: shownStatus(full.document.status, form.document.department.preparerConfirmMode) } };
  return { form: shownForm, state, versions, approval: await approvalFor(user, form.document), stages: await stageStamps(form.document.id, form.document.lastSubmittedAt, form.document.status.code) };
}

/** Mốc từng giai đoạn của lần nộp hiện tại (thời điểm + người xác nhận), như Theo dõi trình ký; bỏ mốc của giai đoạn sau giai đoạn hiện tại (đã lùi bước) */
async function stageStamps(documentId: string, lastSubmittedAt: Date | null, statusCode: string) {
  const stages: Record<string, { at: Date; by: string } | null> = Object.fromEntries(STAGES.map((s) => [s.code, null]));
  if (!lastSubmittedAt) return stages;
  const acts = await prisma.documentActivity.findMany({
    where: { documentId, type: { in: ["SUBMIT", "RESUBMIT", "FORWARD", "APPROVE"] }, startedAt: { gte: lastSubmittedAt } },
    select: { startedAt: true, actor: { select: { fullName: true } }, status: { select: { code: true } } },
    orderBy: { startedAt: "asc" },
  });
  const cur = stageIndex(statusCode);
  for (const a of acts) {
    const i = stageIndex(a.status?.code);
    if (i >= 0 && (cur < 0 || i <= cur)) stages[a.status!.code] = { at: a.startedAt, by: a.actor.fullName };
  }
  return stages;
}

export async function updateForm(user: CurrentUser, id: string, body: { content: FormContent; reason?: string | null }, ip?: string | null) {
  const form = await loadForm(user, id);
  if (!canHandle(user, form)) throw new AppErrorLite(403, "Bạn không có quyền sửa phiếu này");
  if (form.status !== "DRAFT") throw new AppErrorLite(409, "Phiếu đã in, không được sửa nội dung. Hãy dùng chức năng Trình ký lại.");
  requireReason(form.resubmitNo, body.reason ?? form.resubmitReason);
  await prisma.signingForm.update({ where: { id }, data: { content: body.content, resubmitReason: form.resubmitNo > 0 ? body.reason ?? form.resubmitReason : null } });
  await audit({ userId: user.id, action: "form.update", entity: "SigningForm", entityId: id, detail: body, ip });
  await syncDocumentFromForm(form.documentId, body.content, user, ip);
  await reportOffCatalog(prisma, form.document, { project: body.content.projectName, contractor: body.content.partnerName });
}

/** Phiếu đã in: cập nhật ô "Nội dung khác" (vd quản lý phụ trách kiểm tra và yêu cầu bổ sung); các ô khác giữ nguyên */
export async function updateOtherContent(user: CurrentUser, id: string, otherContent: string, ip?: string | null) {
  const form = await loadForm(user, id);
  if (!canHandle(user, form)) throw new AppErrorLite(403, "Bạn không có quyền sửa phiếu này");
  if (form.status !== "PRINTED") throw new AppErrorLite(409, "Phiếu chưa in: hãy dùng chức năng Sửa");
  if (CLOSED.includes(form.document.status.category)) throw new AppErrorLite(409, `Hồ sơ đang ở trạng thái "${form.document.status.name}", không sửa được phiếu`);
  const content = form.content as FormContent;
  await prisma.signingForm.update({ where: { id }, data: { content: { ...content, otherContent } } });
  await audit({ userId: user.id, action: "form.update_other", entity: "SigningForm", entityId: id, detail: { code: form.code, from: content.otherContent, to: otherContent }, ip });
}

/**
 * Xóa phiếu.
 * - Phiếu đang soạn: người được xử lý phiếu xóa được (không ảnh hưởng số liệu).
 * - Phiếu đã in (đang trình hoặc đã xong): chỉ Quản trị viên; xóa (ẩn) hồ sơ của phiếu để danh sách, theo dõi
 *   và thống kê không còn số liệu lệch. Hồ sơ vẫn lưu trong CSDL, khôi phục được cho tới khi xóa hẳn.
 */
export async function deleteForm(user: CurrentUser, id: string, ip?: string | null) {
  const form = await loadForm(user, id);
  if (form.status === "DRAFT") {
    if (!canHandle(user, form)) throw new AppErrorLite(403, "Bạn không có quyền xóa phiếu này");
    await prisma.signingForm.delete({ where: { id } });
    await audit({ userId: user.id, action: "form.delete_draft", entity: "SigningForm", entityId: id, detail: { code: form.code }, ip });
    return { documentDeleted: false };
  }
  if (user.role !== "ADMIN") throw new AppErrorLite(403, "Phiếu đã in chỉ Quản trị viên được xóa");
  await prisma.document.update({ where: { id: form.documentId }, data: { deletedAt: new Date() } });
  await audit({ userId: user.id, action: "form.delete", entity: "SigningForm", entityId: id, detail: { code: form.code, document: form.document.code, status: form.document.status.name }, ip });
  return { documentDeleted: true };
}

/**
 * Người dùng xác nhận đã in.
 * - Phiếu đang soạn: khóa nội dung + ghi nhận trình ký vào hồ sơ.
 * - Phiếu đã in: chỉ cho in lại khi hồ sơ chưa chuyển sang Ban kiểm soát.
 */
export async function confirmPrint(user: CurrentUser, id: string, ip?: string | null) {
  const form = await loadForm(user, id);
  if (!canHandle(user, form)) throw new AppErrorLite(403, "Bạn không có quyền in phiếu này");
  const state = await formState(user, form);
  const now = new Date();

  if (form.status === "PRINTED") {
    if (!state.canReprint && state.bksReturned) {
      throw new AppErrorLite(409, "Ban kiểm soát đã trả hồ sơ: không được in lại phiếu cũ. Vui lòng chọn \"Trình ký lại\".");
    }
    if (!state.canReprint) {
      throw new AppErrorLite(409, state.atBks
        ? "Hồ sơ đã chuyển sang Ban kiểm soát: không được in lại phiếu."
        : "Không được in lại phiếu này (không phải phiếu mới nhất hoặc hồ sơ đã kết thúc).");
    }
    await prisma.$transaction([
      prisma.signingFormPrint.create({ data: { formId: id, printedById: user.id, printedAt: now, isReprint: true } }),
      prisma.signingForm.update({ where: { id }, data: { printCount: { increment: 1 } } }),
    ]);
    await audit({ userId: user.id, action: "form.reprint", entity: "SigningForm", entityId: id, detail: { code: form.code }, ip });
    return { reprint: true };
  }

  if (!state.canPrint) throw new AppErrorLite(409, "Không thể in phiếu này");
  // Đồng bộ số lần với số lần trình thực tế của hồ sơ (phòng khi hồ sơ được trình bằng cách khác trong lúc soạn phiếu)
  const resubmitNo = form.document.submissionCount;
  requireReason(resubmitNo, form.resubmitReason);
  const content = form.content as FormContent;
  const note = resubmitNo > 0 ? `Phiếu ${form.code} - Trình lần ${resubmitNo + 1}. Lý do: ${form.resubmitReason}` : `Phiếu ${form.code} - Trình ký lần đầu`;

  await performAction(
    form.documentId,
    { action: "submit", at: now, note, withdrawPending: true },
    user,
    ip,
  );
  // Khóa phiếu: điều kiện status = DRAFT để chống bấm xác nhận 2 lần đồng thời
  const locked = await prisma.signingForm.updateMany({
    where: { id, status: "DRAFT" },
    data: { status: "PRINTED", printedAt: now, printCount: 1, resubmitNo, code: formCode(form.document.code, resubmitNo), content: { ...content } },
  });
  if (!locked.count) throw new AppErrorLite(409, "Phiếu đã được xác nhận in trước đó");
  await prisma.signingFormPrint.create({ data: { formId: id, printedById: user.id, printedAt: now } });
  await audit({ userId: user.id, action: "form.print", entity: "SigningForm", entityId: id, detail: { code: form.code, resubmitNo }, ip });
  return { reprint: false };
}

/** Hoàn về soạn phiếu: bỏ lần nộp trình của phiếu (như chưa in), phiếu trở lại đang soạn để sửa rồi in lại */
export async function unprintForm(user: CurrentUser, id: string, ip?: string | null) {
  const form = await loadForm(user, id);
  const state = await formState(user, form);
  if (!state.canUnprint) {
    if (form.createdById !== user.id) throw new AppErrorLite(403, "Chỉ người tạo phiếu được hoàn về soạn phiếu");
    if (state.atBks) throw new AppErrorLite(409, "Hồ sơ đã chuyển sang Ban kiểm soát: không hoàn về soạn phiếu được");
    throw new AppErrorLite(409, "Không hoàn về soạn phiếu được (phiếu chưa in, không phải phiếu mới nhất hoặc hồ sơ không còn chờ Phụ trách liên quan / Quản lý phòng ban)");
  }
  const r = await undoLastSubmission(form.documentId, form.printedAt!, user, async (tx) => {
    const n = await tx.signingForm.updateMany({ where: { id, status: "PRINTED" }, data: { status: "DRAFT", printedAt: null, printCount: 0 } });
    if (!n.count) throw new AppErrorLite(409, "Phiếu đã được hoàn về soạn trước đó");
  }, ip);
  await audit({ userId: user.id, action: "form.unprint", entity: "SigningForm", entityId: id, detail: { code: form.code }, ip });
  return r;
}

/** Trình ký lại: tạo phiếu mới (sao chép nội dung), số lần tự tăng, bắt buộc lý do */
/**
 * Trình ký lại: tạo phiếu mới (đang soạn) để in ký lại, bắt buộc lý do.
 * Lỗi do Ban kiểm soát trả về được BKS ghi nhận khi bấm "Trả về" (không ghi ở đây).
 */
export async function resubmitForm(user: CurrentUser, id: string, input: { reason: string }, ip?: string | null) {
  const reason = input.reason;
  const form = await loadForm(user, id);
  const state = await formState(user, form);
  if (!state.canResubmit) {
    if (!state.isLatest) throw new AppErrorLite(409, "Chỉ trình ký lại từ phiếu mới nhất của hồ sơ");
    if (state.atBks) throw new AppErrorLite(409, noWithdrawMessage(form.document.status.name));
    throw new AppErrorLite(409, "Không thể trình ký lại phiếu này");
  }
  const resubmitNo = form.document.submissionCount;
  requireReason(resubmitNo, reason);
  const draft = await prisma.signingForm.findFirst({ where: { documentId: form.documentId, status: "DRAFT" } });
  if (draft) throw new AppErrorLite(409, "Hồ sơ đang có một phiếu chưa in");
  const old = form.content as FormContent;
  const today = new Date();
  const content: FormContent = {
    ...old,
    submitDate: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`,
  };
  const created = await prisma.signingForm.create({ data: { code: formCode(form.document.code, resubmitNo), documentId: form.documentId, resubmitNo, resubmitReason: reason.trim() || null, content, createdById: user.id } });
  await audit({ userId: user.id, action: "form.resubmit", entity: "SigningForm", entityId: created.id, detail: { from: form.code, code: created.code, resubmitNo, reason }, ip });
  return created;
}

// ---------------------------------------------------------------- Danh sách & thống kê
export const listSchema = z.object({
  q: z.string().optional(),
  projectId: z.string().optional(),
  departmentId: z.string().optional(),
  createdById: z.string().optional(),
  kind: z.enum(["first", "resubmit", "draft"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(1000).default(20),
});

export function listWhere(user: CurrentUser, p: z.infer<typeof listSchema>): Prisma.SigningFormWhereInput {
  const and: Prisma.SigningFormWhereInput[] = [{ document: documentScopeWhere(user) }];
  if (p.q) {
    and.push({
      OR: [
        { code: { contains: p.q, mode: "insensitive" } },
        { document: { code: { contains: p.q, mode: "insensitive" } } },
        { document: { title: { contains: p.q, mode: "insensitive" } } },
      ],
    });
  }
  if (p.projectId) and.push({ document: { projectId: p.projectId } });
  if (p.departmentId) and.push({ document: { departmentId: p.departmentId } });
  if (p.createdById) and.push({ createdById: p.createdById });
  if (p.kind === "first") and.push({ status: "PRINTED", resubmitNo: 0 });
  if (p.kind === "resubmit") and.push({ status: "PRINTED", resubmitNo: { gt: 0 } });
  if (p.kind === "draft") and.push({ status: "DRAFT" });
  // Thời gian lọc theo ngày in (phiếu đang soạn theo ngày tạo)
  if (p.from || p.to) {
    const to = p.to ? new Date(p.to) : undefined;
    to?.setHours(23, 59, 59, 999);
    const range = { ...(p.from ? { gte: new Date(p.from) } : {}), ...(to ? { lte: to } : {}) };
    and.push({ OR: [{ printedAt: range }, { status: "DRAFT", createdAt: range }] });
  }
  return { AND: and };
}

export const formListInclude = {
  createdBy: { select: { id: true, fullName: true } },
  document: { select: { id: true, code: true, title: true, projectText: true, project: { select: { code: true, name: true } }, department: { select: { name: true, preparerConfirmMode: true } }, status: { select: { code: true, name: true, color: true } } } },
} satisfies Prisma.SigningFormInclude;

export async function listForms(user: CurrentUser, p: z.infer<typeof listSchema>) {
  const where = listWhere(user, p);
  // Danh sách chỉ phiếu của hồ sơ chưa tới Ban kiểm soát (BKS trả về: quay lại người lập để trình lại) và phiếu trình ký lại đang soạn
  // của hồ sơ Lãnh đạo đã ký; thống kê vẫn tính mọi phiếu
  const listed: Prisma.SigningFormWhereInput = { AND: [where, { OR: [
    { document: { status: { code: { in: [STATUS.PREPARING, STATUS.STAGE_CHECK, STATUS.STAGE_MANAGER, STATUS.BKS_RETURNED] } } } },
    { status: "DRAFT", document: { status: { code: STATUS.CEO_SIGNED } } },
  ] }] };
  const [total, rows, all] = await Promise.all([
    prisma.signingForm.count({ where: listed }),
    prisma.signingForm.findMany({ where: listed, include: formListInclude, orderBy: [{ createdAt: "desc" }], skip: (p.page - 1) * p.pageSize, take: p.pageSize }),
    prisma.signingForm.findMany({ where, select: { status: true, resubmitNo: true, printCount: true, createdById: true, documentId: true, createdBy: { select: { fullName: true } }, document: { select: { departmentId: true, department: { select: { name: true } } } } } }),
  ]);
  const printed = all.filter((f) => f.status === "PRINTED");
  const stats = {
    printed: printed.length,
    first: printed.filter((f) => f.resubmitNo === 0).length,
    resubmit: printed.filter((f) => f.resubmitNo > 0).length,
    reprints: printed.reduce((a, f) => a + Math.max(0, f.printCount - 1), 0),
    drafts: all.length - printed.length,
    documents: new Set(printed.map((f) => f.documentId)).size,
  };
  // Tổng hợp theo một chiều (người thực hiện / phòng ban trình ký)
  const tally = (key: (f: (typeof all)[number]) => string, name: (f: (typeof all)[number]) => string) => {
    const m = new Map<string, { name: string; printed: number; first: number; resubmit: number; reprints: number; drafts: number }>();
    for (const f of all) {
      const r = m.get(key(f)) ?? { name: name(f), printed: 0, first: 0, resubmit: 0, reprints: 0, drafts: 0 };
      if (f.status === "PRINTED") {
        r.printed++;
        if (f.resubmitNo === 0) r.first++;
        else r.resubmit++;
        r.reprints += Math.max(0, f.printCount - 1);
      } else r.drafts++;
      m.set(key(f), r);
    }
    return [...m.values()].sort((a, b) => b.printed - a.printed);
  };
  const byUser = tally((f) => f.createdById, (f) => f.createdBy.fullName);
  const byDepartment = tally((f) => f.document.departmentId, (f) => f.document.department.name);
  const shownRows = rows.map((r) => ({ ...r, document: { ...r.document, status: shownStatus(r.document.status, r.document.department.preparerConfirmMode) } }));
  return { total, page: p.page, pageSize: p.pageSize, rows: shownRows, stats, byUser, byDepartment };
}
