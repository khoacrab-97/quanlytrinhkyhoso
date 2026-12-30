// Kiểm thử quy tắc phiếu trình ký: in -> khóa, in lại khi chưa tới Ban kiểm soát, sau đó phải trình ký lại có lý do.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { prisma } from "../src/lib/prisma";
import { confirmPrint, contentSchema, createForm, deleteForm, formatFormCode, listForms, listSchema, resubmitForm, unprintForm, updateForm, updateOtherContent, formState } from "../src/server/signingForms";
import { performAction } from "../src/server/workflow";
import { deleteDocument, purgeDeletedDocument, restoreDocument } from "../src/server/documents";
import { uploadDir } from "../src/server/storage";
import { dismissOffCatalog, listOffCatalog, resolveOffCatalog } from "../src/server/offCatalog";
import { CATALOGS, listCatalog } from "../src/server/catalogs";
import { typeFitsDept } from "../src/lib/client";
import type { CurrentUser } from "../src/server/session";

let me: CurrentUser;
let docId = "";
let formId = "";
let newDoc: Parameters<typeof createForm>[0]["newDocument"] = null;
const content = {
  docTitle: "Công văn cam kết hoàn thành HĐ & PLHĐ số 10/2025/PLHĐ", projectName: "Trung tâm triển lãm quy hoạch", partnerName: "Ban QLDA",
  submitDate: "2026-11-25", departmentName: "Phòng Dự án", otherContent: "", preparerName: "Quản trị hệ thống", relatedPersonName: "", managerName: "",
};

before(async () => {
  const u = await prisma.user.findUniqueOrThrow({ where: { username: "admin" } });
  me = { id: u.id, username: u.username, fullName: u.fullName, role: "ADMIN", dataScope: "ALL", departmentId: u.departmentId, departmentName: null, divisionId: null, position: null, projectIds: [], preferences: {}, isBks: false, approvalRole: "ADMIN", catalogGrants: [] };
  // Dự án riêng của file test (các file test chạy song song), xóa sau khi chạy
  const [t, p, d] = await Promise.all([prisma.documentType.findFirstOrThrow(), prisma.project.upsert({ where: { code_name: { code: "TEST-SF", name: "Công trình test phiếu" } }, update: {}, create: { code: "TEST-SF", name: "Công trình test phiếu" } }), prisma.department.findFirstOrThrow()]);
  newDoc = { typeId: t.id, projectId: p.id, departmentId: d.id, contractorId: null, recipientId: null, preparerId: null, docNumber: null };
  // Phòng ban có Phụ trách liên quan thì hồ sơ in nộp dừng ở bước Phụ trách liên quan
  await prisma.user.upsert({ where: { username: "test.sf.ptlq" }, update: { departmentId: d.id, isRelatedPerson: true, active: true }, create: { username: "test.sf.ptlq", fullName: "Test PTLQ", passwordHash: "x", departmentId: d.id, isRelatedPerson: true } });
  const f = await createForm({ documentId: null, newDocument: newDoc, content, reason: null }, me);
  formId = f.id;
  docId = f.documentId;
  await prisma.document.update({ where: { id: docId }, data: { isSample: true } });
});

after(async () => {
  await prisma.document.delete({ where: { id: docId } }).catch(() => {});
  await prisma.project.deleteMany({ where: { code: "TEST-SF", documents: { none: {} } } });
  await prisma.user.deleteMany({ where: { username: "test.sf.ptlq" } });
  // Tên ngoài danh mục do các phiếu test ghi nhận
  await prisma.offCatalogName.deleteMany({ where: { name: { in: [content.projectName, content.partnerName, "Các công trình của CĐT test nhập tay", "CĐT test nhập tay"] } } });
  await prisma.$disconnect();
});

const load = (id: string) => prisma.signingForm.findUniqueOrThrow({ where: { id }, include: { document: { include: { status: true, recipient: true, department: true } } } });

describe("Mã phiếu", () => {
  test("Mã phòng - Năm - Tháng - 4 số, theo giờ Việt Nam", () => {
    assert.equal(formatFormCode("DA", new Date("2026-11-15T03:00:00Z"), 1), "DA-2026-11-0001");
    assert.equal(formatFormCode("DA", new Date("2026-11-30T18:00:00Z"), 25), "DA-2026-12-0025"); // 01:00 ngày 1/12 giờ Việt Nam
  });
});

describe("Phiếu trình ký", () => {
  test("phiếu mới: lần đầu, đang soạn, sửa được", async () => {
    const f = await load(formId);
    assert.equal(f.status, "DRAFT");
    assert.equal(f.resubmitNo, 0);
    assert.ok(f.code.startsWith(`${f.document.department.code}-`), "mã phiếu bắt đầu bằng mã phòng");
    assert.match(f.code, /-\d{4}-\d{2}-\d{4}$/);
    assert.equal(f.code, f.document.code, "mã phiếu lần đầu = mã hồ sơ");
    await updateForm(me, formId, { content: { ...content, otherContent: "Bổ sung bản gốc" } });
    await assert.rejects(() => updateOtherContent(me, formId, "x"), /Phiếu chưa in/);
  });

  test("hồ sơ gấp: mức ưu tiên hồ sơ theo ô tích trên phiếu, trình ký lại giữ dấu gấp", async () => {
    const f = await createForm({ documentId: null, newDocument: newDoc, content: { ...content, urgent: true }, reason: null }, me);
    try {
      const priority = async () => (await load(f.id)).document.priority;
      assert.equal(await priority(), 1);
      await updateForm(me, f.id, { content: { ...content, urgent: false } });
      assert.equal(await priority(), 2);
      await updateForm(me, f.id, { content: contentSchema.parse({ ...content, urgent: true }) });
      assert.equal(await priority(), 1);
      await updateForm(me, f.id, { content }); // phiếu cũ chưa có ô Hồ sơ gấp
      assert.equal(await priority(), 1);
      await updateForm(me, f.id, { content: { ...content, urgent: true } });
      await confirmPrint(me, f.id);
      const r = await resubmitForm(me, f.id, { reason: "Trình lại hồ sơ gấp" });
      assert.equal((r.content as { urgent?: boolean }).urgent, true);
    } finally {
      await prisma.document.delete({ where: { id: f.documentId } });
    }
  });

  test("không được trình ký lại khi chưa in", async () => {
    await assert.rejects(() => resubmitForm(me, formId, { reason: "Lý do bất kỳ" }), /Không thể trình ký lại/);
  });

  test("xác nhận in -> khóa phiếu + hồ sơ được ghi nhận trình lần 1", async () => {
    await confirmPrint(me, formId);
    const f = await load(formId);
    assert.equal(f.status, "PRINTED");
    assert.equal(f.printCount, 1);
    assert.ok(f.printedAt);
    assert.equal(f.document.submissionCount, 1);
    await assert.rejects(() => updateForm(me, formId, { content }), /không được sửa/);
    // Phiếu đã in: chỉ cập nhật được ô Nội dung khác, các ô khác giữ nguyên
    await updateOtherContent(me, formId, "Quản lý yêu cầu bổ sung biên bản");
    const after = (await load(formId)).content as typeof content;
    assert.equal(after.otherContent, "Quản lý yêu cầu bổ sung biên bản");
    assert.equal(after.docTitle, content.docTitle);
  });

  test("in lại khi chưa tới Ban kiểm soát được ghi nhận", async () => {
    const r = await confirmPrint(me, formId);
    assert.equal(r.reprint, true);
    assert.equal((await load(formId)).printCount, 2);
    assert.equal(await prisma.signingFormPrint.count({ where: { formId } }), 2);
  });

  test("in lại không giới hạn thời gian khi hồ sơ chưa tới Ban kiểm soát", async () => {
    await prisma.signingForm.update({ where: { id: formId }, data: { printedAt: new Date(Date.now() - 3 * 86_400_000) } });
    const st = await formState(me, await load(formId));
    assert.equal(st.canReprint, true, "đã in 3 ngày vẫn in lại được");
    assert.equal(st.canResubmit, true);
    assert.equal((await confirmPrint(me, formId)).reprint, true);
  });

  test("trình ký lại bắt buộc lý do, số lần tự tăng = 1", async () => {
    await assert.rejects(() => resubmitForm(me, formId, { reason: "abc" }), /bắt buộc nhập lý do/);
    const f2 = await resubmitForm(me, formId, { reason: "Chủ đầu tư yêu cầu bổ sung chữ ký" });
    assert.equal(f2.resubmitNo, 1);
    assert.equal(f2.status, "DRAFT");
    assert.equal(f2.resubmitReason, "Chủ đầu tư yêu cầu bổ sung chữ ký");
    const docCode = (await prisma.document.findUniqueOrThrow({ where: { id: docId } })).code;
    assert.equal(f2.code, `${docCode}.01`, "phiếu trình lại lần 1 = mã hồ sơ + .01");
    // phiếu cũ không còn là phiếu mới nhất
    await assert.rejects(() => resubmitForm(me, formId, { reason: "Lý do khác nữa" }), /phiếu mới nhất/);

    await confirmPrint(me, f2.id);
    const d = await prisma.document.findUniqueOrThrow({ where: { id: docId }, include: { status: true, submissions: { orderBy: { round: "asc" } } } });
    assert.equal(d.submissionCount, 2);
    assert.equal(d.status.code, "STAGE_CHECK", "in ký lại -> quay về giai đoạn Trình Phụ trách liên quan");
    assert.equal(d.submissions[0].result, "WITHDRAWN", "lần trình trước đang chờ được đánh dấu rút lại");
    assert.equal(d.submissions[1].result, "PENDING");
    const note = await prisma.documentActivity.findFirstOrThrow({ where: { documentId: docId, content: { contains: f2.code } }, orderBy: { startedAt: "desc" } });
    assert.match(note.content ?? "", /Trình lần 2\./, "phiếu trình ký lại đầu tiên = trình lần 2");
  });

  test("ở Ban kiểm soát: người lập chưa trình ký lại được; BKS bấm Trả về (nhóm lỗi) rồi mới trình ký lại", async () => {
    const forms = await prisma.signingForm.findMany({ where: { documentId: docId }, orderBy: { resubmitNo: "desc" } });
    const latest = forms[0];
    await performAction(docId, { action: "advance", stage: "STAGE_BKS" }, me);
    const atBks = await formState(me, await load(latest.id));
    assert.equal(atBks.atBks, true);
    assert.equal(atBks.canReprint, false, "đã chuyển sang Ban kiểm soát: không in lại");
    await assert.rejects(() => confirmPrint(me, latest.id), /Ban kiểm soát: không được in lại/);
    await assert.rejects(() => resubmitForm(me, latest.id, { reason: "Sai số liệu bảng tổng hợp" }), /không được rút về/);
    const cat = await prisma.errorCategory.findFirstOrThrow({ where: { code: "ND" } });
    await performAction(docId, { action: "return", requirement: "Sai số liệu bảng tổng hợp", errors: [{ categoryId: cat.id, customReason: "Sai số liệu bảng tổng hợp" }] }, me);
    const f = await resubmitForm(me, latest.id, { reason: "Sai số liệu bảng tổng hợp" });
    assert.equal(f.resubmitNo, 2);
    assert.match(f.code, /\.02$/);
    assert.equal(f.resubmitReason, "Sai số liệu bảng tổng hợp");
    const d = await prisma.document.findUniqueOrThrow({ where: { id: docId }, include: { status: true, returns: { include: { errors: true } } } });
    assert.equal(d.status.code, "BKS_RETURNED");
    assert.equal(d.returnCount, 1);
    assert.equal(d.returns[0].errors[0].categoryId, cat.id);
    assert.equal(d.returns[0].errors[0].customReason, "Sai số liệu bảng tổng hợp");
    // BKS đã trả về: phiếu cũ không được in lại
    const st = await formState(me, await load(latest.id));
    assert.equal(st.canReprint, false);
    await assert.rejects(() => confirmPrint(me, latest.id), /không được in lại/);
    // In phiếu mới -> quay về giai đoạn đầu
    await confirmPrint(me, f.id);
    assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: docId }, include: { status: true } })).status.code, "STAGE_CHECK");
  });

  test("trình ký lại khi chưa tới Ban kiểm soát: chỉ cần lý do, không tính lỗi", async () => {
    const f = await prisma.signingForm.findFirstOrThrow({ where: { documentId: docId }, orderBy: { resubmitNo: "desc" } });
    await prisma.signingForm.update({ where: { id: f.id }, data: { printedAt: new Date(Date.now() - 61 * 60_000) } });
    const f4 = await resubmitForm(me, f.id, { reason: "Mất bản in, in lại" });
    assert.equal(f4.resubmitNo, 3);
    assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: docId } })).returnCount, 1);
    await deleteForm(me, f4.id);
  });

  test("hồ sơ đã có trình -> phiếu tạo mới tự là trình lại, bắt buộc lý do", async () => {
    // tạo lần 4 theo luồng tạo phiếu cho hồ sơ có sẵn
    await prisma.signingForm.updateMany({ where: { documentId: docId }, data: { printedAt: new Date(Date.now() - 2 * 3600_000) } });
    await assert.rejects(() => createForm({ documentId: docId, newDocument: null, content, reason: null }, me), /bắt buộc nhập lý do/);
    const f3 = await createForm({ documentId: docId, newDocument: null, content, reason: "Trình lại sau khi bổ sung hồ sơ" }, me);
    assert.equal(f3.resubmitNo, 3);
    assert.match(f3.code, /\.03$/);
    await assert.rejects(() => createForm({ documentId: docId, newDocument: null, content, reason: "Thêm phiếu nữa" }, me), /phiếu chưa in/);
  });

  test("phiếu đã in: chỉ Quản trị viên xóa được, hồ sơ được ẩn (còn trong CSDL)", async () => {
    const printed = await prisma.signingForm.findFirstOrThrow({ where: { documentId: docId, status: "PRINTED" } });
    const manager = { ...me, role: "MANAGER" as const, approvalRole: "STAFF" as const };
    await assert.rejects(() => deleteForm(manager, printed.id), /chỉ Quản trị viên/);
    assert.deepEqual(await deleteForm(me, printed.id), { documentDeleted: true });
    assert.ok((await prisma.document.findUniqueOrThrow({ where: { id: docId } })).deletedAt, "hồ sơ bị ẩn, vẫn còn trong CSDL");
    assert.ok(await prisma.signingForm.count({ where: { documentId: docId } }), "phiếu vẫn lưu để khôi phục");
  });

  test("Quản trị viên xóa hồ sơ: ẩn, khôi phục được; xóa hẳn kèm file đính kèm là bước riêng", async () => {
    const f = await createForm({ documentId: null, newDocument: newDoc, content, reason: null }, me);
    const stored = `test-${Date.now()}.txt`;
    await fs.mkdir(uploadDir(), { recursive: true });
    await fs.writeFile(path.join(uploadDir(), stored), "x");
    await prisma.attachment.create({ data: { documentId: f.documentId, fileName: "a.txt", storedName: stored, mimeType: "text/plain", size: 1, uploadedById: me.id } });
    await deleteDocument(f.documentId, me, undefined);
    assert.ok((await prisma.document.findUniqueOrThrow({ where: { id: f.documentId } })).deletedAt, "xóa = ẩn hồ sơ");
    await fs.access(path.join(uploadDir(), stored)); // file vẫn còn để khôi phục
    await restoreDocument(f.documentId);
    assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: f.documentId } })).deletedAt, null, "khôi phục được");
    await assert.rejects(() => purgeDeletedDocument(f.documentId), /không có trong danh sách đã xóa/, "chỉ xóa hẳn hồ sơ đã xóa");
    await deleteDocument(f.documentId, me, undefined);
    await purgeDeletedDocument(f.documentId);
    assert.equal(await prisma.document.findUnique({ where: { id: f.documentId } }), null, "đã xóa hẳn khỏi CSDL");
    await assert.rejects(() => fs.access(path.join(uploadDir(), stored)), "file đính kèm đã bị xóa khỏi ổ đĩa");
  });

  test("dự án có Chủ đầu tư: chọn được NCC / thầu phụ bất kỳ, không chọn được Chủ đầu tư của dự án khác", async () => {
    const [inv, inv2, ncc] = await Promise.all([
      prisma.contractor.create({ data: { code: "TEST-SF-CDT", name: "CĐT test phiếu", kind: "INVESTOR" } }),
      prisma.contractor.create({ data: { code: "TEST-SF-CDT2", name: "CĐT test dự án khác", kind: "INVESTOR" } }),
      prisma.contractor.create({ data: { code: "TEST-SF-NCC", name: "NCC test phiếu", kind: "SUPPLIER" } }),
    ]);
    await prisma.project.update({ where: { id: newDoc!.projectId! }, data: { investorId: inv.id } });
    const created: string[] = [];
    try {
      const f = await createForm({ documentId: null, newDocument: { ...newDoc!, contractorId: ncc.id }, content, reason: null }, me);
      created.push(f.documentId);
      assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: f.documentId } })).contractorId, ncc.id, "NCC chưa gắn với dự án vẫn chọn được");
      await assert.rejects(() => createForm({ documentId: null, newDocument: { ...newDoc!, contractorId: inv2.id }, content, reason: null }, me), /không phải Chủ đầu tư của dự án/);
    } finally {
      await prisma.document.deleteMany({ where: { id: { in: created } } });
      await prisma.project.update({ where: { id: newDoc!.projectId! }, data: { investorId: null } });
      await prisma.contractor.deleteMany({ where: { id: { in: [inv.id, inv2.id, ncc.id] } } });
    }
  });

  test("nhập tay dự án ngoài danh mục: lưu được, hồ sơ giữ tên đã nhập, không thêm vào Danh mục", async () => {
    const name = "Các công trình của CĐT test nhập tay";
    assert.equal(contentSchema.safeParse({ ...content, projectName: "  " }).success, false, "ô Dự án / Công trình trên phiếu bắt buộc nhập");
    await assert.rejects(() => createForm({ documentId: null, newDocument: { ...newDoc!, projectId: null }, content: { ...content, projectName: "" }, reason: null }, me), /Chọn công trình/);
    const f = await createForm({ documentId: null, newDocument: { ...newDoc!, projectId: null, contractorId: null }, content: { ...content, projectName: name, partnerName: "CĐT test nhập tay" }, reason: null }, me);
    const d = await prisma.document.findUniqueOrThrow({ where: { id: f.documentId } });
    assert.equal(d.projectId, null);
    assert.equal(d.projectText, name);
    assert.equal(d.contractorText, "CĐT test nhập tay", "hồ sơ giữ tên CĐT / NCC nhập tay");
    assert.equal(await prisma.project.count({ where: { name } }), 0, "không thêm công trình vào Danh mục");
    await assert.rejects(() => prisma.document.update({ where: { id: f.documentId }, data: { projectText: " " } }), /Document_project_required/, "CSDL không cho hồ sơ thiếu công trình");
    await prisma.document.delete({ where: { id: f.documentId } });
  });
});

describe("Hoàn về soạn phiếu", () => {
  test("người tạo phiếu hoàn về soạn trước Ban kiểm soát: bỏ lần nộp như chưa in, sửa rồi in lại vẫn là lần đó", async () => {
    const f = await createForm({ documentId: null, newDocument: newDoc, content, reason: null }, me);
    const id = f.documentId;
    await prisma.document.update({ where: { id }, data: { isSample: true } });
    const doc = () => prisma.document.findUniqueOrThrow({ where: { id }, include: { status: true, submissions: true, returns: { include: { errors: true } } } });
    try {
      // Lần đầu: hoàn về -> Đang soạn, chưa có lần nộp nào
      await confirmPrint(me, f.id);
      const ptlq = await prisma.user.findUniqueOrThrow({ where: { username: "test.sf.ptlq" } });
      await assert.rejects(() => unprintForm({ ...me, id: ptlq.id }, f.id), /Chỉ người tạo phiếu/);
      await unprintForm(me, f.id);
      let d = await doc();
      assert.equal(d.status.code, "PREPARING");
      assert.equal(d.submissionCount, 0);
      assert.equal(d.submissions.length, 0);
      assert.equal(d.firstSubmittedAt, null);
      assert.equal((await load(f.id)).status, "DRAFT");
      // Sửa phiếu đang soạn: hồ sơ cập nhật theo (tên, công trình khớp danh mục, CĐT / NCC nhập tay)
      await updateForm(me, f.id, { content: { ...content, docTitle: "Tên sửa trên phiếu", projectName: "công trình TEST PHIẾU", partnerName: "NCC test nhập tay", otherContent: "Sửa sau khi hoàn về" } });
      d = await doc();
      assert.equal(d.title, "Tên sửa trên phiếu");
      assert.equal(d.projectId, newDoc!.projectId, "tên công trình khớp danh mục (không phân biệt hoa thường)");
      assert.equal(d.projectText, null);
      assert.equal(d.contractorId, null);
      assert.equal(d.contractorText, "NCC test nhập tay");
      // Đã có phiếu in: không Đổi trạng thái về Đang soạn phiếu
      const preparing = await prisma.documentStatus.findUniqueOrThrow({ where: { code: "PREPARING" } });
      await confirmPrint(me, f.id);
      d = await doc();
      assert.equal(d.submissionCount, 1, "in lại sau khi hoàn về vẫn là lần trình 1");
      await assert.rejects(() => performAction(id, { action: "change_status", statusId: preparing.id, note: "Thêm nội dung" }, me), /Hoàn về soạn phiếu/);
      assert.equal((await load(f.id)).resubmitNo, 0);
      // Dữ liệu lệch cũ (hồ sơ đã bị đổi về Đang soạn, phiếu vẫn In, lần nộp treo): người tạo vẫn hoàn về soạn phiếu được
      await prisma.document.update({ where: { id }, data: { statusId: preparing.id } });
      assert.equal((await formState(me, await load(f.id))).canUnprint, true);
      await unprintForm(me, f.id);
      d = await doc();
      assert.equal(d.status.code, "PREPARING");
      assert.equal(d.submissionCount, 0);
      assert.equal(d.submissions.length, 0);
      assert.equal((await load(f.id)).status, "DRAFT");
      await confirmPrint(me, f.id);
      assert.equal((await doc()).submissionCount, 1);

      // Đã tới Ban kiểm soát: không hoàn về được
      await performAction(id, { action: "advance", stage: "STAGE_BKS" }, me);
      assert.equal((await formState(me, await load(f.id))).canUnprint, false);
      await assert.rejects(() => unprintForm(me, f.id), /Ban kiểm soát/);

      // BKS trả -> in ký lại -> hoàn về: hồ sơ về BKS trả về, lần trả mở lại
      const cat = await prisma.errorCategory.findFirstOrThrow({ where: { code: "ND" } });
      await performAction(id, { action: "return", requirement: "Sai số liệu", errors: [{ categoryId: cat.id, customReason: "Sai số liệu" }] }, me);
      const f2 = await resubmitForm(me, f.id, { reason: "Sửa số liệu theo BKS" });
      await confirmPrint(me, f2.id);
      d = await doc();
      assert.equal(d.submissionCount, 2);
      assert.equal(d.returns[0].fixStatus, "CLOSED");
      await unprintForm(me, f2.id);
      d = await doc();
      assert.equal(d.status.code, "BKS_RETURNED");
      assert.equal(d.submissionCount, 1);
      assert.equal(d.submissions.length, 1);
      assert.equal(d.submissions[0].result, "RETURNED");
      assert.equal(d.returns[0].fixStatus, "OPEN", "lần trả mở lại");
      assert.equal(d.returns[0].errors[0].resolved, false);
      assert.equal((await load(f2.id)).status, "DRAFT");
      await confirmPrint(me, f2.id);
      d = await doc();
      assert.equal(d.submissionCount, 2);
      assert.equal(d.status.code, "STAGE_CHECK");
    } finally {
      await prisma.document.delete({ where: { id } }).catch(() => {});
    }
  });

  test("Lãnh đạo đã ký vẫn trình ký lại được (yếu tố khách quan): mã .01, trình lần 2, không tính lỗi; hoàn về soạn thì hồ sơ lại là đã ký", async () => {
    const f = await createForm({ documentId: null, newDocument: newDoc, content, reason: null }, me);
    const id = f.documentId;
    await prisma.document.update({ where: { id }, data: { isSample: true } });
    const doc = () => prisma.document.findUniqueOrThrow({ where: { id }, include: { status: true, submissions: { orderBy: { round: "asc" } }, returns: true } });
    const listed = async () => (await listForms(me, listSchema.parse({ q: f.code }))).rows.map((r) => r.code);
    try {
      await confirmPrint(me, f.id);
      await performAction(id, { action: "advance", stage: "CEO_SIGNED" }, me);
      const signed = await doc();
      assert.equal(signed.status.code, "CEO_SIGNED");
      const st = await formState(me, await load(f.id));
      assert.equal(st.canResubmit, true);
      assert.equal(st.canReprint, false, "phiếu đã ký không in lại");
      // Chỉ trình lại qua phiếu có lý do, không nộp thẳng
      await assert.rejects(() => performAction(id, { action: "submit" }, me), /Không thể thực hiện/);
      await assert.rejects(() => resubmitForm(me, f.id, { reason: "abc" }), /bắt buộc nhập lý do/);

      const f2 = await resubmitForm(me, f.id, { reason: "Khách hàng yêu cầu điều chỉnh khối lượng" });
      assert.equal(f2.code, `${f.code}.01`);
      assert.equal(f2.resubmitNo, 1);
      assert.equal((await doc()).status.code, "CEO_SIGNED", "chưa in thì hồ sơ vẫn là đã ký");
      assert.deepEqual(await listed(), [f2.code], "danh sách có phiếu đang soạn, không có phiếu đã ký");

      await confirmPrint(me, f2.id);
      let d = await doc();
      assert.equal(d.status.code, "STAGE_CHECK");
      assert.equal(d.submissionCount, 2);
      assert.equal(d.returnCount, 0);
      assert.equal(d.returns.length, 0, "không ghi nhận lỗi / lần trả");
      assert.deepEqual(d.submissions.map((s) => s.result), ["APPROVED", "PENDING"], "lần ký trước giữ nguyên trong lịch sử");
      assert.equal(d.approvedAt, null);
      assert.equal(d.completedAt, null);

      await unprintForm(me, f2.id);
      d = await doc();
      assert.equal(d.status.code, "CEO_SIGNED");
      assert.equal(d.submissionCount, 1);
      assert.equal(d.submissions[0].result, "APPROVED");
      assert.equal(d.approvedAt?.getTime(), signed.approvedAt?.getTime(), "trả lại ngày ký");
      assert.equal(d.completedAt?.getTime(), signed.completedAt?.getTime());

      await confirmPrint(me, f2.id);
      await performAction(id, { action: "advance", stage: "CEO_SIGNED" }, me);
      d = await doc();
      assert.equal(d.status.code, "CEO_SIGNED");
      assert.ok(d.approvedAt!.getTime() > signed.approvedAt!.getTime(), "ngày ký theo lần ký mới");
      assert.deepEqual(d.submissions.map((s) => s.result), ["APPROVED", "APPROVED"]);
      // Hồ sơ đã hủy thì không trình ký lại
      const cancelled = await prisma.documentStatus.findUniqueOrThrow({ where: { code: "CANCELLED" } });
      await prisma.document.update({ where: { id }, data: { statusId: cancelled.id } });
      await assert.rejects(() => resubmitForm(me, f2.id, { reason: "Khách hàng yêu cầu điều chỉnh" }), /Không thể trình ký lại/);
    } finally {
      await prisma.document.delete({ where: { id } }).catch(() => {});
    }
  });
});

describe("Tên ngoài danh mục", () => {
  test("tên mới ghi nhận + báo Quản trị viên một lần; gán vào danh mục thì hồ sơ chuyển sang mục danh mục", async () => {
    const tag = Date.now().toString(36);
    const projectName = `CT nhập tay ${tag}`;
    const partnerName = `NCC nhập tay ${tag}`;
    const admins = await prisma.user.count({ where: { role: "ADMIN", active: true, deletedAt: null } });
    const notes = (name: string) => prisma.notification.count({ where: { type: "OFF_CATALOG", message: { contains: `"${name}"` } } });
    const mk = (p: string, c: string) => createForm({ documentId: null, newDocument: { ...newDoc!, projectId: null, contractorId: null }, content: { ...content, projectName: p, partnerName: c }, reason: null }, me);
    const row = async (name: string) => (await listOffCatalog()).find((r) => r.name.toLowerCase() === name.toLowerCase());
    const ids: string[] = [];
    let projectId = "";
    let investorId = "";
    try {
      ids.push((await mk(projectName, partnerName)).documentId);
      assert.equal(await notes(projectName), admins, "công trình mới: báo mọi Quản trị viên");
      assert.equal(await notes(partnerName), admins, "NCC mới: báo mọi Quản trị viên");
      // Hồ sơ khác dùng lại tên đã ghi nhận (khác hoa thường): không báo lại
      ids.push((await mk(projectName.toUpperCase(), partnerName)).documentId);
      assert.equal(await notes(projectName.toUpperCase()), 0);
      assert.equal((await row(projectName))?.docs.length, 2, "liệt kê các hồ sơ mang tên này");
      // Quản trị viên thêm vào danh mục rồi gán: cả 2 hồ sơ chuyển sang công trình trong danh mục, tên hết chờ xem xét
      // Công trình: Chủ đầu tư lấy theo phiếu trình ký; khớp mục CĐT trong danh mục thì kèm id để điền sẵn
      assert.deepEqual((await row(projectName))?.investor, { name: partnerName, id: null });
      investorId = (await prisma.contractor.create({ data: { code: `TEST-OC-${tag}`, name: partnerName, kind: "INVESTOR" } })).id;
      assert.deepEqual((await row(projectName))?.investor, { name: partnerName, id: investorId });
      const rowId = (await row(projectName))!.id;
      projectId = (await prisma.project.create({ data: { code: `TEST-OC-${tag}`, name: projectName } })).id;
      assert.equal((await resolveOffCatalog({ id: rowId, targetId: projectId }, me.id)).updated, 2);
      const docs = await prisma.document.findMany({ where: { id: { in: ids } } });
      assert.ok(docs.every((d) => d.projectId === projectId && d.projectText === null));
      assert.ok((await prisma.offCatalogName.findUniqueOrThrow({ where: { id: rowId } })).resolvedAt, "tên đã xem xét");
    } finally {
      await prisma.document.deleteMany({ where: { id: { in: ids } } });
      await prisma.offCatalogName.deleteMany({ where: { name: { in: [projectName, partnerName] } } });
      if (projectId) await prisma.project.delete({ where: { id: projectId } });
      if (investorId) await prisma.contractor.delete({ where: { id: investorId } });
    }
  });

  test("tên gõ trên phiếu của hồ sơ đã có cũng được ghi nhận và báo", async () => {
    const tag = Date.now().toString(36);
    const partnerName = `NCC gõ trên phiếu ${tag}`;
    try {
      // Hồ sơ đã có (tạo kèm phiếu), sau đó sửa ô tên đối tác trên phiếu
      const f = await createForm({ documentId: null, newDocument: newDoc, content, reason: null }, me);
      await updateForm(me, f.id, { content: { ...content, partnerName } });
      assert.equal(await prisma.notification.count({ where: { type: "OFF_CATALOG", message: { contains: `"${partnerName}"` } } }), await prisma.user.count({ where: { role: "ADMIN", active: true, deletedAt: null } }));
      const r = (await listOffCatalog()).find((x) => x.name === partnerName);
      assert.equal(r?.kind, "contractor");
      assert.deepEqual(r?.docs.map((d) => d.id), [f.documentId], "hiện hồ sơ ghi nhận lần đầu");
      assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: f.documentId } })).contractorText, partnerName, "hồ sơ cập nhật theo phiếu đang soạn");
      // Gỡ (không thêm vào danh mục): hết chờ xem xét, gõ lại tên này không báo lại
      await dismissOffCatalog(r!.id, me.id);
      assert.equal((await listOffCatalog()).some((x) => x.name === partnerName), false, "đã gỡ khỏi danh sách");
      await updateForm(me, f.id, { content: { ...content, partnerName } });
      assert.equal(await prisma.notification.count({ where: { type: "OFF_CATALOG", message: { contains: `"${partnerName}"` } } }), await prisma.user.count({ where: { role: "ADMIN", active: true, deletedAt: null } }), "không báo lại");
      await prisma.document.delete({ where: { id: f.documentId } });
    } finally {
      await prisma.offCatalogName.deleteMany({ where: { name: partnerName } });
    }
  });
});

describe("Danh mục công trình: Chủ đầu tư nhập tay", () => {
  test("tên có trong danh mục thì dùng lại (không phân biệt hoa/thường), tên mới thì tự thêm Chủ đầu tư", async () => {
    const tag = Date.now();
    const known = await prisma.contractor.create({ data: { code: `TEST-INV-${tag}`, name: `CĐT test có sẵn ${tag}`, kind: "INVESTOR" } });
    const newName = `CĐT test mới ${tag}`;
    try {
      const a: Record<string, unknown> = { kind: "CONSTRUCTION", investor: known.name.toUpperCase() };
      await CATALOGS.projects.beforeSave!(a, null, me.id);
      assert.equal(a.investorId, known.id);
      assert.equal(a.investor, known.name);

      const b: Record<string, unknown> = { kind: "CONSTRUCTION", investor: newName };
      await CATALOGS.projects.beforeSave!(b, null, me.id);
      const created = await prisma.contractor.findUniqueOrThrow({ where: { id: b.investorId as string } });
      assert.equal(created.kind, "INVESTOR");
      assert.equal(created.name, newName);
      assert.match(created.code, /^CDT-\d{3}$/);
      assert.equal(created.createdById, me.id);

      await assert.rejects(async () => CATALOGS.projects.beforeSave!({ kind: "CONSTRUCTION", investor: null }, null, me.id), /Nhập Chủ đầu tư/);
    } finally {
      await prisma.contractor.deleteMany({ where: { OR: [{ id: known.id }, { name: newName }] } });
    }
  });
});

describe("Danh mục công trình: ID tự cấp theo phân loại", () => {
  test("thêm mới và đổi phân loại thì cấp ID theo DT / DA / VHCT; mã cũ giữ nguyên khi phân loại", async () => {
    const tag = Date.now();
    const inv = await prisma.contractor.create({ data: { code: `TEST-INV-${tag}`, name: `CĐT test ${tag}`, kind: "INVESTOR" } });
    const save = async (data: Record<string, unknown>, existing: Record<string, unknown> | null = null) => {
      const d = { investor: inv.name, name: `CT test ID ${tag}`, ...data };
      await CATALOGS.projects.beforeSave!(d, existing, me.id);
      return d as Record<string, unknown>;
    };
    try {
      const a = await save({ kind: "CONSTRUCTION" });
      assert.match(a.code as string, /^DA-\d{3,}$/);
      const row = await prisma.project.create({ data: a as never });
      assert.equal(Number((await save({ kind: "CONSTRUCTION" })).code!.toString().slice(3)), Number(row.code.slice(3)) + 1, "số thứ tự tăng tiếp");
      assert.match((await save({ kind: "MAINTENANCE" })).code as string, /^DT-\d{3,}$/);
      assert.match((await save({ kind: "OPERATION" })).code as string, /^VHCT-\d{3,}$/);

      assert.equal((await save({ kind: "CONSTRUCTION" }, row)).code, undefined, "không đổi phân loại: giữ ID");
      assert.match((await save({ kind: "MAINTENANCE" }, row)).code as string, /^DT-\d{3,}$/);

      // Công trình cũ: chưa phân loại vẫn sửa được, phân loại xong vẫn giữ mã cũ (đánh số lại một lượt sau)
      const old = { ...row, code: "CT-CU-01", kind: null };
      assert.equal((await save({ kind: null }, old)).code, undefined);
      assert.equal((await save({ kind: "CONSTRUCTION" }, old)).code, undefined);
      assert.equal((await save({ kind: "MAINTENANCE" }, { ...old, kind: "CONSTRUCTION" })).code, undefined);

      await assert.rejects(() => save({ kind: null }), /Chọn phân loại/);
      await assert.rejects(() => save({ kind: null }, row), /Chọn phân loại/);
    } finally {
      await prisma.project.deleteMany({ where: { name: `CT test ID ${tag}` } });
      await prisma.contractor.delete({ where: { id: inv.id } });
    }
  });
});

describe("Danh mục loại hồ sơ: áp dụng cho nhiều phòng ban", () => {
  test("lọc theo từng phòng ban đều thấy loại hồ sơ; để trống là dùng chung", async () => {
    const tag = Date.now();
    const [d1, d2, d3] = await prisma.department.findMany({ take: 3, orderBy: { code: "asc" } });
    assert.deepEqual((CATALOGS.documentTypes.schema.parse({ code: `T${tag}`, name: "x" }) as { departmentIds: string[] }).departmentIds, [], "mặc định dùng chung");
    const t2 = await prisma.documentType.create({ data: { code: `TEST-LHS-${tag}`, name: "Loại test 2 phòng", departmentIds: [d1.id, d2.id] } });
    try {
      const has = async (deptId: string) => (await listCatalog("documentTypes", new URLSearchParams({ departmentIds: deptId }))).some((r) => r.id === t2.id);
      assert.equal(await has(d1.id), true);
      assert.equal(await has(d2.id), true);
      assert.equal(await has(d3.id), false);
      assert.equal(typeFitsDept(t2, d2.id), true);
      assert.equal(typeFitsDept(t2, d3.id), false);
      assert.equal(typeFitsDept({ departmentIds: [] }, d3.id), true, "dùng chung");
    } finally {
      await prisma.documentType.delete({ where: { id: t2.id } });
    }
  });
});
