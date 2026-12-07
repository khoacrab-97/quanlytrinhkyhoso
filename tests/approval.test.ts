// Kiểm thử thẩm quyền xác nhận giai đoạn: Phụ trách liên quan (đúng khối) -> Quản lý phòng ban -> Ban kiểm soát.
// Tạo phòng ban, khối, người dùng tạm và xóa sạch sau khi chạy.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import { createDocument, updateDocument } from "../src/server/documents";
import { performAction, type Actor } from "../src/server/workflow";
import { loadApprover, pendingForWhere } from "../src/server/approval";
import { documentScopeWhere } from "../src/server/scope";
import type { CurrentUser } from "../src/server/session";

const TAG = `T${Date.now().toString(36)}`;
const ids = { dept: "", bksDept: "", createdBksDept: false, users: [] as string[], doc: "" };
const u: Record<string, Actor> = {};

async function mkUser(key: string, data: { departmentId: string; divisionId?: string | null; isRelatedPerson?: boolean; isDeptManager?: boolean }) {
  const x = await prisma.user.create({ data: { username: `${TAG}.${key}`.toLowerCase(), fullName: `Test ${key}`, passwordHash: "x", role: "STAFF", dataScope: "DEPARTMENT", ...data } });
  ids.users.push(x.id);
  u[key] = { id: x.id, role: "STAFF", departmentId: x.departmentId };
}

before(async () => {
  const dept = await prisma.department.create({ data: { code: `${TAG}-PB`, name: "Phòng test thẩm quyền" } });
  ids.dept = dept.id;
  const k1 = await prisma.division.create({ data: { code: `${TAG}-K1`, name: "Khối 1", departmentId: dept.id } });
  const k2 = await prisma.division.create({ data: { code: `${TAG}-K2`, name: "Khối 2", departmentId: dept.id } });
  let bks = await prisma.department.findUnique({ where: { code: "BKS" } });
  if (!bks) { bks = await prisma.department.create({ data: { code: "BKS", name: "Ban kiểm soát" } }); ids.createdBksDept = true; }
  ids.bksDept = bks.id;
  await mkUser("lap", { departmentId: dept.id, divisionId: k1.id });
  await mkUser("ptlq1", { departmentId: dept.id, divisionId: k1.id, isRelatedPerson: true });
  await mkUser("ptlq2", { departmentId: dept.id, divisionId: k2.id, isRelatedPerson: true });
  await mkUser("qlpb", { departmentId: dept.id, isDeptManager: true });
  await mkUser("bks", { departmentId: bks.id });
  const type = await prisma.documentType.findFirstOrThrow();
  const p = await prisma.project.create({ data: { code: `${TAG}-CT`, name: "Công trình test" } }); // dự án riêng của file test
  const doc = await createDocument(
    { docNumber: null, title: "Hồ sơ test thẩm quyền", typeId: type.id, projectId: p.id, contractorId: null, departmentId: dept.id, preparerId: u.lap.id, submitterId: null, recipientId: null, preparedDate: new Date(Date.now() - 86_400_000), priority: 2, notes: null, customFields: null },
    u.lap,
    { isSample: true },
  );
  ids.doc = doc.id;
  await performAction(doc.id, { action: "submit" }, u.lap);
});

after(async () => {
  await prisma.document.deleteMany({ where: { project: { code: `${TAG}-CT` } } });
  await prisma.document.delete({ where: { id: ids.doc } }).catch(() => {});
  await prisma.project.deleteMany({ where: { code: `${TAG}-CT` } });
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids.users } } });
  await prisma.notification.deleteMany({ where: { userId: { in: ids.users } } });
  await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
  await prisma.division.deleteMany({ where: { departmentId: ids.dept } });
  await prisma.department.delete({ where: { id: ids.dept } });
  if (ids.createdBksDept) await prisma.department.delete({ where: { id: ids.bksDept } });
  await prisma.$disconnect();
});

const status = async () => (await prisma.document.findUniqueOrThrow({ where: { id: ids.doc }, include: { status: true } })).status.code;
// Hồ sơ có nằm trong phạm vi theo dõi của người này không
const sees = async (who: string, approvalRole: CurrentUser["approvalRole"]) => {
  const x = await prisma.user.findUniqueOrThrow({ where: { id: u[who].id } });
  const cu: CurrentUser = { id: x.id, username: x.username, fullName: x.fullName, role: "STAFF", dataScope: "DEPARTMENT", departmentId: x.departmentId, departmentName: null, divisionId: x.divisionId, position: null, projectIds: [], preferences: {}, isBks: approvalRole === "BKS", approvalRole, catalogGrants: [] };
  return (await prisma.document.count({ where: { AND: [{ id: ids.doc }, documentScopeWhere(cu)] } })) === 1;
};
const pings = (who: string) => prisma.notification.count({ where: { userId: u[who].id, type: "PENDING_APPROVAL", documentId: ids.doc } });
const advance = (who: string, stage: string) => performAction(ids.doc, { action: "advance", stage: stage as never }, u[who]);
/** Chế độ xác nhận của phòng ban test (chọn riêng từng phòng ban) */
const setMode = (mode: string) => prisma.department.update({ where: { id: ids.dept }, data: { preparerConfirmMode: mode } });
const pendingIds = async (who: string) =>
  (await prisma.document.findMany({ where: { AND: [{ id: ids.doc }, pendingForWhere(await loadApprover(prisma, u[who].id))] }, select: { id: true } })).map((d) => d.id);

describe("Thẩm quyền xác nhận giai đoạn", () => {
  test("Trình Phụ trách liên quan: chỉ PTLQ cùng khối với người lập xác nhận được", async () => {
    assert.equal(await status(), "STAGE_CHECK");
    await assert.rejects(() => advance("lap", "STAGE_MANAGER"), /Chỉ Phụ trách liên quan/);
    await assert.rejects(() => advance("ptlq2", "STAGE_MANAGER"), /Chỉ Phụ trách liên quan/);
    await assert.rejects(() => advance("qlpb", "STAGE_MANAGER"), /Chỉ Phụ trách liên quan/);
    assert.deepEqual(await pendingIds("ptlq1"), [ids.doc], "hiện trong Chờ tôi xác nhận của PTLQ đúng khối");
    assert.deepEqual(await pendingIds("ptlq2"), []);
    assert.equal(await pings("ptlq1"), 1, "PTLQ đúng khối được nhắc");
    assert.equal(await pings("ptlq2"), 0, "PTLQ khối khác không bị nhắc");
    assert.equal(await pings("qlpb"), 0);
    assert.equal(await sees("ptlq1", "RELATED"), true, "PTLQ đúng khối theo dõi được");
    assert.equal(await sees("ptlq2", "RELATED"), false, "PTLQ khối khác không thấy");
    assert.equal(await sees("qlpb", "DEPT_MANAGER"), true);
    assert.equal(await sees("bks", "BKS"), false, "BKS chưa thấy khi Quản lý phòng ban chưa phê duyệt");
  });

  test("Không được xác nhận vượt giai đoạn", async () => {
    await assert.rejects(() => advance("ptlq1", "STAGE_BKS"), /giai đoạn kế tiếp/);
  });

  test("PTLQ xác nhận Đã kiểm tra -> chờ Quản lý phòng ban", async () => {
    await advance("ptlq1", "STAGE_MANAGER");
    assert.equal(await status(), "STAGE_MANAGER");
    await assert.rejects(() => advance("ptlq1", "STAGE_BKS"), /Chỉ Quản lý phòng ban/);
    assert.deepEqual(await pendingIds("qlpb"), [ids.doc]);
    assert.equal(await pings("qlpb"), 1, "Quản lý phòng ban được nhắc");
  });

  test("Đang duyệt: không đổi được phòng ban / người lập để giành thẩm quyền", async () => {
    const d = await prisma.document.findUniqueOrThrow({ where: { id: ids.doc } });
    const input = {
      docNumber: d.docNumber, title: d.title, typeId: d.typeId, projectId: d.projectId, contractorId: d.contractorId,
      departmentId: d.departmentId, preparerId: d.preparerId, submitterId: d.submitterId, recipientId: d.recipientId,
      preparedDate: d.preparedDate, priority: d.priority, notes: d.notes, customFields: null,
    };
    await assert.rejects(() => updateDocument(ids.doc, { ...input, preparerId: u.ptlq2.id }, u.qlpb), /không được đổi phòng ban hoặc người lập/);
    await assert.rejects(() => updateDocument(ids.doc, { ...input, departmentId: ids.bksDept }, u.qlpb), /không được đổi phòng ban hoặc người lập/);
  });

  test("Quản lý phòng ban phê duyệt -> chờ Ban kiểm soát", async () => {
    await advance("qlpb", "STAGE_BKS");
    assert.equal(await status(), "STAGE_BKS");
    assert.deepEqual(await pendingIds("bks"), [ids.doc], "BKS thấy hồ sơ của phòng khác");
    assert.equal(await pings("bks"), 1, "Ban kiểm soát được nhắc");
    assert.equal(await sees("bks", "BKS"), true, "BKS thấy khi đã được phê duyệt");
  });

  test("Đang ở Ban kiểm soát: người lập không rút về trình lại được", async () => {
    await assert.rejects(() => performAction(ids.doc, { action: "submit", withdrawPending: true }, u.lap), /không được rút về/);
    assert.equal(await status(), "STAGE_BKS");
  });

  test("Chỉ Ban kiểm soát được trả về; BKS trả về -> chờ in ký lại", async () => {
    const cat = await prisma.errorCategory.findFirstOrThrow();
    const ret = (who: string) => performAction(ids.doc, { action: "return", requirement: "Sai số liệu", errors: [{ categoryId: cat.id, customReason: "Sai số liệu" }] }, u[who]);
    await assert.rejects(() => ret("qlpb"), /Chỉ Ban kiểm soát/);
    await assert.rejects(() => ret("lap"), /Chỉ Ban kiểm soát/);
    await ret("bks");
    assert.equal(await status(), "BKS_RETURNED");
  });

  test("In ký lại -> đi lại đủ các cấp; BKS kiểm duyệt là ghi nhận luôn Lãnh đạo đã ký", async () => {
    await performAction(ids.doc, { action: "submit" }, u.lap);
    assert.equal(await sees("bks", "BKS"), true, "BKS vẫn theo dõi hồ sơ đang trình ký lại sau khi trả về");
    await advance("ptlq1", "STAGE_MANAGER");
    await advance("qlpb", "STAGE_BKS");
    await assert.rejects(() => advance("lap", "STAGE_CEO"), /Chỉ Ban kiểm soát/);
    await assert.rejects(() => advance("qlpb", "STAGE_CEO"), /Chỉ Ban kiểm soát/);
    await advance("bks", "STAGE_CEO");
    assert.equal(await status(), "CEO_SIGNED", "Ban kiểm soát kiểm duyệt -> Lãnh đạo đã ký, không cần bấm thêm");
    const marks = await prisma.documentActivity.findMany({ where: { documentId: ids.doc, type: { in: ["FORWARD", "APPROVE"] }, status: { code: { in: ["STAGE_CEO", "CEO_SIGNED"] } } }, include: { status: true } });
    assert.deepEqual(marks.map((m) => m.status!.code).sort(), ["CEO_SIGNED", "STAGE_CEO"], "ghi đủ mốc BKS đã kiểm duyệt và Lãnh đạo đã ký");
    const news = (title: string) => prisma.notification.count({ where: { userId: u.lap.id, documentId: ids.doc, type: "STAGE_DONE", title } });
    assert.equal(await news("Lãnh đạo đã ký hồ sơ"), 1, "người lập được báo Lãnh đạo đã ký");
    assert.equal(await news("Ban kiểm soát đã kiểm duyệt hồ sơ"), 0, "chỉ một thông báo");
    assert.equal(await prisma.notification.count({ where: { userId: u.lap.id, documentId: ids.doc, type: "RETURN" } }), 1, "người lập đã được báo khi BKS trả về");
    assert.equal(await prisma.notification.count({ where: { userId: u.qlpb.id, documentId: ids.doc, type: "STAGE_DONE" } }), 0, "chỉ báo người lập");
    const d = await prisma.document.findUniqueOrThrow({ where: { id: ids.doc }, include: { status: true } });
    assert.equal(d.status.code, "CEO_SIGNED");
    assert.ok(d.approvedAt);
    assert.equal(d.returnCount, 1);
  });

  test("Chế độ người lập tự xác nhận: người lập bấm xác nhận thay PTLQ và Quản lý phòng ban, không thay Ban kiểm soát", async () => {
    const type = await prisma.documentType.findFirstOrThrow();
    const p = await prisma.project.findUniqueOrThrow({ where: { code: `${TAG}-CT` } });
    const doc = await createDocument(
      { docNumber: null, title: "Hồ sơ người lập tự xác nhận", typeId: type.id, projectId: p.id, contractorId: null, departmentId: ids.dept, preparerId: u.lap.id, submitterId: null, recipientId: null, preparedDate: new Date(Date.now() - 86_400_000), priority: 2, notes: null, customFields: null },
      u.lap,
      { isSample: true },
    );
    const adv = (who: string, stage: string) => performAction(doc.id, { action: "advance", stage: stage as never }, u[who]);
    const pend = async (who: string) => (await prisma.document.count({ where: { AND: [{ id: doc.id }, pendingForWhere(await loadApprover(prisma, u[who].id))] } })) === 1;
    try {
      await setMode("0");
      await performAction(doc.id, { action: "submit" }, u.lap);
      await assert.rejects(() => adv("lap", "STAGE_MANAGER"), /Chỉ Phụ trách liên quan/, "chế độ cũ: người lập không xác nhận được");
      assert.equal(await pend("lap"), false);

      await setMode("1");
      assert.equal(await pend("lap"), true, "hiện trong Chờ tôi xác nhận của người lập");
      assert.equal(await pend("ptlq1"), true, "PTLQ vẫn thấy chờ xác nhận");
      await assert.rejects(() => adv("ptlq2", "STAGE_MANAGER"), /Chỉ Phụ trách liên quan/, "người khác vẫn không xác nhận được");
      await adv("lap", "STAGE_MANAGER");
      const act = await prisma.documentActivity.findFirstOrThrow({ where: { documentId: doc.id, type: "FORWARD" }, orderBy: { startedAt: "desc" } });
      assert.match(act.content ?? "", /Người lập xác nhận thay/);
      assert.equal(await prisma.notification.count({ where: { userId: u.qlpb.id, documentId: doc.id, type: "PENDING_APPROVAL" } }), 1, "Quản lý phòng ban vẫn được nhắc");
      await adv("lap", "STAGE_BKS");
      await assert.rejects(() => adv("lap", "STAGE_CEO"), /Chỉ Ban kiểm soát/);
      assert.equal(await pend("lap"), false, "giai đoạn Ban kiểm soát không còn chờ người lập");
    } finally {
      await setMode("0");
      await prisma.document.delete({ where: { id: doc.id } });
    }
  });

  test("Chế độ người lập tự xác nhận: Quản lý phòng ban vẫn tự phê duyệt được", async () => {
    // (đã kiểm ở các test trên với chế độ tắt; khi bật, quy tắc của QLPB không đổi)
    const type = await prisma.documentType.findFirstOrThrow();
    const p = await prisma.project.findUniqueOrThrow({ where: { code: `${TAG}-CT` } });
    const doc = await createDocument(
      { docNumber: null, title: "Hồ sơ QLPB tự duyệt khi bật chế độ", typeId: type.id, projectId: p.id, contractorId: null, departmentId: ids.dept, preparerId: u.lap.id, submitterId: null, recipientId: null, preparedDate: new Date(Date.now() - 86_400_000), priority: 2, notes: null, customFields: null },
      u.lap,
      { isSample: true },
    );
    try {
      await setMode("1");
      await performAction(doc.id, { action: "submit" }, u.lap);
      await performAction(doc.id, { action: "advance", stage: "STAGE_MANAGER" as never }, u.ptlq1);
      await performAction(doc.id, { action: "advance", stage: "STAGE_BKS" as never }, u.qlpb);
      assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: doc.id }, include: { status: true } })).status.code, "STAGE_BKS");
    } finally {
      await setMode("0");
      await prisma.document.delete({ where: { id: doc.id } });
    }
  });

  test("Chế độ Đã chuyển BKS: in xong chờ người lập bấm Đã chuyển BKS (vẫn in ký lại được), bỏ qua PTLQ và QLPB", async () => {
    const type = await prisma.documentType.findFirstOrThrow();
    const p = await prisma.project.findUniqueOrThrow({ where: { code: `${TAG}-CT` } });
    const doc = await createDocument(
      { docNumber: null, title: "Hồ sơ chờ Đã chuyển BKS", typeId: type.id, projectId: p.id, contractorId: null, departmentId: ids.dept, preparerId: u.lap.id, submitterId: null, recipientId: null, preparedDate: new Date(Date.now() - 86_400_000), priority: 2, notes: null, customFields: null },
      u.lap,
      { isSample: true },
    );
    const st = async () => (await prisma.document.findUniqueOrThrow({ where: { id: doc.id }, include: { status: true } })).status.code;
    const pend = async (who: string) => (await prisma.document.count({ where: { AND: [{ id: doc.id }, pendingForWhere(await loadApprover(prisma, u[who].id))] } })) === 1;
    const ping = (who: string) => prisma.notification.count({ where: { userId: u[who].id, type: "PENDING_APPROVAL", documentId: doc.id } });
    const adv = (who: string, stage: string) => performAction(doc.id, { action: "advance", stage: stage as never }, u[who]);
    try {
      await setMode("3");
      await performAction(doc.id, { action: "submit", withdrawPending: true }, u.lap);
      assert.equal(await st(), "STAGE_CHECK", "in xong: chờ người lập bấm Đã chuyển BKS");
      assert.equal(await pend("lap"), true, "hiện trong Chờ tôi xác nhận của người lập");
      assert.equal(await pend("ptlq1"), false, "Phụ trách liên quan không phải xác nhận");
      assert.equal(await ping("ptlq1"), 0, "không nhắc Phụ trách liên quan");
      await assert.rejects(() => adv("ptlq1", "STAGE_MANAGER"), /Chỉ người lập được bấm Đã chuyển BKS/);
      await assert.rejects(() => adv("lap", "STAGE_MANAGER"), /chỉ chuyển sang Ban kiểm soát/);

      // Chưa bấm Đã chuyển BKS: vẫn in ký lại được
      await performAction(doc.id, { action: "submit", withdrawPending: true }, u.lap);
      assert.equal(await st(), "STAGE_CHECK");

      await adv("lap", "STAGE_BKS");
      assert.equal(await st(), "STAGE_BKS");
      assert.equal(await pend("bks"), true, "Ban kiểm soát thấy chờ xác nhận");
      assert.equal(await ping("bks"), 1, "Ban kiểm soát được nhắc");
      assert.equal(await pend("lap"), false);
      const marks = await prisma.documentActivity.count({ where: { documentId: doc.id, type: { in: ["FORWARD", "APPROVE"] } } });
      assert.equal(marks, 0, "không ghi mốc Đã kiểm tra / Đã phê duyệt");
      await assert.rejects(() => performAction(doc.id, { action: "submit", withdrawPending: true }, u.lap), /không được rút về/, "đã chuyển BKS thì không in ký lại được");
      await adv("bks", "STAGE_CEO");
      assert.equal(await st(), "CEO_SIGNED");
    } finally {
      await setMode("0");
      await prisma.document.delete({ where: { id: doc.id } });
    }
  });

  test("Chế độ người lập xác nhận tất cả: người lập xác nhận PTLQ, QLPB, BKS, trả về kèm nội dung và Lãnh đạo đã ký", async () => {
    const type = await prisma.documentType.findFirstOrThrow();
    const p = await prisma.project.findUniqueOrThrow({ where: { code: `${TAG}-CT` } });
    const doc = await createDocument(
      { docNumber: null, title: "Hồ sơ người lập xác nhận tất cả", typeId: type.id, projectId: p.id, contractorId: null, departmentId: ids.dept, preparerId: u.lap.id, submitterId: null, recipientId: null, preparedDate: new Date(Date.now() - 86_400_000), priority: 2, notes: null, customFields: null },
      u.lap,
      { isSample: true },
    );
    const adv = (who: string, stage: string) => performAction(doc.id, { action: "advance", stage: stage as never }, u[who]);
    const st = async () => (await prisma.document.findUniqueOrThrow({ where: { id: doc.id }, include: { status: true } })).status.code;
    const pend = async (who: string) => (await prisma.document.count({ where: { AND: [{ id: doc.id }, pendingForWhere(await loadApprover(prisma, u[who].id))] } })) === 1;
    const cat = await prisma.errorCategory.findFirstOrThrow();
    try {
      await setMode("2");
      await performAction(doc.id, { action: "submit" }, u.lap);
      await adv("lap", "STAGE_MANAGER");
      await adv("lap", "STAGE_BKS");
      assert.equal(await pend("lap"), true, "giai đoạn Ban kiểm soát vẫn chờ người lập");
      assert.equal(await pend("bks"), true, "Ban kiểm soát vẫn thấy chờ xác nhận");
      await assert.rejects(() => performAction(doc.id, { action: "return", requirement: "x", errors: [{ categoryId: cat.id, customReason: "x" }] }, u.ptlq2), /Chỉ Ban kiểm soát/, "người khác không trả về được");
      await performAction(doc.id, { action: "return", requirement: "Thiếu chữ ký nhà thầu", errors: [{ categoryId: cat.id, customReason: "Thiếu chữ ký nhà thầu" }] }, u.lap);
      assert.equal(await st(), "BKS_RETURNED");
      const ret = await prisma.documentReturn.findFirstOrThrow({ where: { documentId: doc.id } });
      assert.equal(ret.requirement, "Thiếu chữ ký nhà thầu", "lưu nội dung trả về do người lập nhập");
      const retAct = await prisma.documentActivity.findFirstOrThrow({ where: { documentId: doc.id, type: "RETURN" } });
      assert.match(retAct.content ?? "", /Người lập ghi nhận thay/);

      await performAction(doc.id, { action: "submit" }, u.lap);
      await adv("lap", "STAGE_MANAGER");
      await adv("lap", "STAGE_BKS");
      await adv("lap", "STAGE_CEO");
      assert.equal(await st(), "CEO_SIGNED", "kiểm duyệt thay Ban kiểm soát -> Lãnh đạo đã ký");

      await setMode("1");
      assert.equal(await pend("lap"), false);
    } finally {
      await setMode("0");
      await prisma.document.delete({ where: { id: doc.id } });
    }
  });

  test("Chế độ chỉ PTLQ / QLPB: người lập không xác nhận / trả về thay Ban kiểm soát", async () => {
    const type = await prisma.documentType.findFirstOrThrow();
    const p = await prisma.project.findUniqueOrThrow({ where: { code: `${TAG}-CT` } });
    const doc = await createDocument(
      { docNumber: null, title: "Hồ sơ chế độ 1 ở BKS", typeId: type.id, projectId: p.id, contractorId: null, departmentId: ids.dept, preparerId: u.lap.id, submitterId: null, recipientId: null, preparedDate: new Date(Date.now() - 86_400_000), priority: 2, notes: null, customFields: null },
      u.lap,
      { isSample: true },
    );
    const cat = await prisma.errorCategory.findFirstOrThrow();
    try {
      await setMode("1");
      await performAction(doc.id, { action: "submit" }, u.lap);
      await performAction(doc.id, { action: "advance", stage: "STAGE_MANAGER" as never }, u.lap);
      await performAction(doc.id, { action: "advance", stage: "STAGE_BKS" as never }, u.lap);
      await assert.rejects(() => performAction(doc.id, { action: "return", requirement: "x", errors: [{ categoryId: cat.id, customReason: "x" }] }, u.lap), /Chỉ Ban kiểm soát/);
      await assert.rejects(() => performAction(doc.id, { action: "advance", stage: "STAGE_CEO" as never }, u.lap), /Chỉ Ban kiểm soát/);
    } finally {
      await setMode("0");
      await prisma.document.delete({ where: { id: doc.id } });
    }
  });

  test("Chế độ chọn riêng từng phòng ban: chỉ áp dụng cho hồ sơ của phòng ban trình ký đã chọn", async () => {
    const other = await prisma.department.create({ data: { code: `${TAG}-PB2`, name: "Phòng test chế độ 2", preparerConfirmMode: "2" } });
    const type = await prisma.documentType.findFirstOrThrow();
    const p = await prisma.project.findUniqueOrThrow({ where: { code: `${TAG}-CT` } });
    const mk = (departmentId: string, title: string) => createDocument(
      { docNumber: null, title, typeId: type.id, projectId: p.id, contractorId: null, departmentId, preparerId: u.lap.id, submitterId: null, recipientId: null, preparedDate: new Date(Date.now() - 86_400_000), priority: 2, notes: null, customFields: null },
      u.lap,
      { isSample: true },
    );
    const docs: string[] = [];
    try {
      await setMode("0");
      const own = await mk(ids.dept, "Hồ sơ phòng chế độ 0");
      const inOther = await mk(other.id, "Hồ sơ phòng chế độ 2");
      docs.push(own.id, inOther.id);
      await performAction(own.id, { action: "submit" }, u.lap);
      await performAction(inOther.id, { action: "submit" }, u.lap);
      const pend = async (id: string) => (await prisma.document.count({ where: { AND: [{ id }, pendingForWhere(await loadApprover(prisma, u.lap.id))] } })) === 1;
      assert.equal(await pend(own.id), false, "phòng chế độ 0: không chờ người lập");
      assert.equal(await pend(inOther.id), true, "phòng chế độ 2: chờ người lập");
      await assert.rejects(() => performAction(own.id, { action: "advance", stage: "STAGE_MANAGER" as never }, u.lap), /Chỉ Phụ trách liên quan/);
      // phòng ban mới chưa có Phụ trách liên quan: trình xong chuyển thẳng Quản lý phòng ban
      await performAction(inOther.id, { action: "advance", stage: "STAGE_BKS" as never }, u.lap);
      await performAction(inOther.id, { action: "advance", stage: "STAGE_CEO" as never }, u.lap);
      assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: inOther.id }, include: { status: true } })).status.code, "CEO_SIGNED");
    } finally {
      await prisma.document.deleteMany({ where: { id: { in: docs } } });
      await prisma.department.delete({ where: { id: other.id } });
    }
  });

  test("Người lập là Phụ trách liên quan: bỏ qua bước PTLQ, chuyển thẳng Quản lý phòng ban", async () => {
    const type = await prisma.documentType.findFirstOrThrow();
    const p = await prisma.project.findUniqueOrThrow({ where: { code: `${TAG}-CT` } });
    const doc = await createDocument(
      { docNumber: null, title: "Hồ sơ PTLQ tự lập", typeId: type.id, projectId: p.id, contractorId: null, departmentId: ids.dept, preparerId: u.ptlq1.id, submitterId: null, recipientId: null, preparedDate: new Date(Date.now() - 86_400_000), priority: 2, notes: null, customFields: null },
      u.ptlq1,
      { isSample: true },
    );
    await performAction(doc.id, { action: "submit" }, u.ptlq1);
    const d = await prisma.document.findUniqueOrThrow({ where: { id: doc.id }, include: { status: true } });
    assert.equal(d.status.code, "STAGE_MANAGER");
    assert.equal(await prisma.notification.count({ where: { userId: u.qlpb.id, documentId: doc.id, type: "PENDING_APPROVAL" } }), 1, "Quản lý phòng ban được nhắc");
    await prisma.document.delete({ where: { id: doc.id } });
  });
});
describe("Đổi trạng thái theo giai đoạn (không bắt buộc lý do)", () => {
  /** Hồ sơ mới của người lập, đã in nộp */
  const mkDoc = async (preparer: string, title: string) => {
    const type = await prisma.documentType.findFirstOrThrow();
    const p = await prisma.project.findUniqueOrThrow({ where: { code: `${TAG}-CT` } });
    const doc = await createDocument(
      { docNumber: null, title, typeId: type.id, projectId: p.id, contractorId: null, departmentId: ids.dept, preparerId: u[preparer].id, submitterId: null, recipientId: null, preparedDate: new Date(Date.now() - 86_400_000), priority: 2, notes: null, customFields: null },
      u[preparer],
      { isSample: true },
    );
    await performAction(doc.id, { action: "submit" }, u[preparer]);
    return doc.id;
  };
  const code = async (id: string) => (await prisma.document.findUniqueOrThrow({ where: { id }, include: { status: true } })).status.code;
  const change = (id: string, who: string, stage: string) => performAction(id, { action: "change_stage", stage: stage as never }, u[who]);

  test("Người tạo chỉ lùi bước trước Ban kiểm soát; người khác không đổi được", async () => {
    await setMode("0");
    const id = await mkDoc("lap", "Hồ sơ đổi trạng thái - người tạo");
    await performAction(id, { action: "advance", stage: "STAGE_MANAGER" as never }, u.ptlq1);
    await assert.rejects(() => change(id, "ptlq1", "STAGE_CHECK"), /Không được đổi/, "không phải người tạo");
    await assert.rejects(() => change(id, "lap", "STAGE_CEO"), /Không được đổi/, "người tạo không tiến bằng Đổi trạng thái");
    await change(id, "lap", "STAGE_CHECK");
    assert.equal(await code(id), "STAGE_CHECK");
    const act = await prisma.documentActivity.findFirstOrThrow({ where: { documentId: id, type: "STATUS_CHANGE" }, orderBy: { startedAt: "desc" } });
    assert.match(act.content ?? "", /^Đổi trạng thái: /);
    assert.doesNotMatch(act.content ?? "", /Lý do/, "không ghi lý do");
    await assert.rejects(() => change(id, "lap", "STAGE_CHECK"), /Không được đổi/, "đang ở bước đầu: không lùi nữa");
    // Tới Ban kiểm soát: người tạo không đổi được nữa
    await performAction(id, { action: "advance", stage: "STAGE_MANAGER" as never }, u.ptlq1);
    await performAction(id, { action: "advance", stage: "STAGE_BKS" as never }, u.qlpb);
    await assert.rejects(() => change(id, "lap", "STAGE_CEO"), /Không được đổi/);
  });

  test("Hồ sơ đã bỏ qua bước Phụ trách liên quan: không lùi về bước đó", async () => {
    const id = await mkDoc("ptlq1", "Hồ sơ PTLQ tự lập - đổi trạng thái");
    assert.equal(await code(id), "STAGE_MANAGER");
    await assert.rejects(() => change(id, "ptlq1", "STAGE_CHECK"), /không qua bước Phụ trách liên quan/);
  });

  test("Ban kiểm soát đổi trong phạm vi BKS đã kiểm duyệt / Lãnh đạo đã ký", async () => {
    const id = await mkDoc("lap", "Hồ sơ đổi trạng thái - BKS");
    await assert.rejects(() => change(id, "bks", "STAGE_CEO"), /Không được đổi/, "chưa tới Ban kiểm soát");
    await performAction(id, { action: "advance", stage: "STAGE_MANAGER" as never }, u.ptlq1);
    await performAction(id, { action: "advance", stage: "STAGE_BKS" as never }, u.qlpb);
    await assert.rejects(() => change(id, "bks", "STAGE_CHECK"), /Không được đổi/);
    // Ban kiểm soát -> Lãnh đạo đã ký: ghi đủ mốc BKS đã kiểm duyệt và Lãnh đạo đã ký, lần trình được duyệt
    await change(id, "bks", "CEO_SIGNED");
    assert.equal(await code(id), "CEO_SIGNED");
    const marks = await prisma.documentActivity.findMany({ where: { documentId: id, type: { in: ["FORWARD", "APPROVE"] }, status: { code: { in: ["STAGE_CEO", "CEO_SIGNED"] } } } });
    assert.equal(marks.length, 2);
    let d = await prisma.document.findUniqueOrThrow({ where: { id }, include: { submissions: true } });
    assert.ok(d.approvedAt);
    assert.equal(d.submissions.at(-1)!.result, "APPROVED");
    // Lãnh đạo đã ký -> BKS đã kiểm duyệt (chờ Lãnh đạo ký): bỏ mốc ký
    await change(id, "bks", "STAGE_CEO");
    assert.equal(await code(id), "STAGE_CEO");
    d = await prisma.document.findUniqueOrThrow({ where: { id }, include: { submissions: true } });
    assert.equal(d.approvedAt, null);
    assert.equal(d.submissions.at(-1)!.result, "PENDING");
    await assert.rejects(() => change(id, "lap", "CEO_SIGNED"), /Không được đổi/, "người tạo không đổi ở giai đoạn BKS");
    await change(id, "bks", "CEO_SIGNED");
    assert.equal(await code(id), "CEO_SIGNED");
  });
});
