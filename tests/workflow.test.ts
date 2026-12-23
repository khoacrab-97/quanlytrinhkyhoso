// Kiểm thử luồng 4 giai đoạn trực tiếp trên CSDL (cần DB đã migrate + seed).
//   In phiếu -> Trình Phụ trách liên quan > Quản lý phòng ban ký duyệt > Ban kiểm soát > Lãnh đạo đã ký
//   Ban kiểm soát trả về -> phải in ký lại, quay về giai đoạn đầu.
// Chạy: npm test
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import { createDocument } from "../src/server/documents";
import { allowedActions, performAction, type Actor } from "../src/server/workflow";
import { computeKpis, dashboard, errorAnalytics, reportStaff, reportSummary } from "../src/server/analytics";
import type { CurrentUser } from "../src/server/session";

let actor: Actor;
let docId = "";
const day = (n: number) => new Date(Date.now() - n * 86_400_000);

before(async () => {
  const admin = await prisma.user.findUniqueOrThrow({ where: { username: "admin" } });
  actor = { id: admin.id, role: "ADMIN", departmentId: admin.departmentId };
  const [type, project, dept] = await Promise.all([
    prisma.documentType.findFirstOrThrow({ where: { code: "TTGD" } }),
    prisma.project.upsert({ where: { code_name: { code: "TEST-CT", name: "Công trình test" } }, update: {}, create: { code: "TEST-CT", name: "Công trình test" } }), // dự án riêng của file test
    prisma.department.findFirstOrThrow(),
  ]);
  const p = project;
  const doc = await createDocument(
    { docNumber: "TEST/001", title: "Hồ sơ kiểm thử tự động", typeId: type.id, projectId: p.id, contractorId: null, departmentId: dept.id, preparerId: admin.id, submitterId: null, recipientId: null, preparedDate: day(10), priority: 2, notes: null, customFields: null },
    actor,
    { isSample: true },
  );
  docId = doc.id;
  // Phòng ban có Phụ trách liên quan thì hồ sơ in nộp dừng ở bước Phụ trách liên quan
  await prisma.user.upsert({ where: { username: "test.wf.ptlq" }, update: { departmentId: dept.id, isRelatedPerson: true, active: true }, create: { username: "test.wf.ptlq", fullName: "Test PTLQ", passwordHash: "x", departmentId: dept.id, isRelatedPerson: true } });
});

after(async () => {
  await prisma.document.delete({ where: { id: docId } }).catch(() => {});
  await prisma.project.deleteMany({ where: { code: "TEST-CT", documents: { none: {} } } });
  await prisma.user.deleteMany({ where: { username: "test.wf.ptlq" } });
  await prisma.$disconnect();
});

const load = () =>
  prisma.document.findUniqueOrThrow({
    where: { id: docId },
    include: { status: true, submissions: { orderBy: { round: "asc" } }, returns: { include: { errors: true }, orderBy: { returnedAt: "asc" } }, statusHistory: true, activities: { include: { status: true } } },
  });

describe("Luồng 4 giai đoạn, Ban kiểm soát trả nhiều lần", () => {
  test("hồ sơ mới: Đang soạn phiếu, mã tự sinh, không có hạn xử lý", async () => {
    const d = await load();
    assert.equal(d.status.code, "PREPARING");
    assert.match(d.code, /^[A-Z0-9]+-\d{4}-\d{2}-\d{4}$/, "mã hồ sơ cùng kiểu mã phiếu: Mã phòng-Năm-Tháng-4 số");
    assert.equal(d.dueDate, null);
  });

  test("chưa in nộp thì không xác nhận giai đoạn được", async () => {
    await assert.rejects(() => performAction(docId, { action: "advance", stage: "STAGE_MANAGER", at: day(9) }, actor), /Không thể thực hiện/);
  });

  test("in nộp lần 1 -> Trình Phụ trách liên quan", async () => {
    await performAction(docId, { action: "submit", at: day(9) }, actor);
    const d = await load();
    assert.equal(d.status.code, "STAGE_CHECK");
    assert.equal(d.submissionCount, 1);
    assert.equal(d.dueDate, null, "không còn tính hạn xử lý");
  });

  test("Phụ trách liên quan / QL phòng ban không được trả hồ sơ, chỉ Ban kiểm soát", async () => {
    const cat = await prisma.errorCategory.findFirstOrThrow({ where: { code: "KH" } });
    await assert.rejects(() => performAction(docId, { action: "return", at: day(8), errors: [{ categoryId: cat.id, customReason: "x" }] }, actor), /Ban kiểm soát/);
    assert.deepEqual(allowedActions((await load()).status).includes("return"), false);
  });

  test("xác nhận QL phòng ban ký duyệt rồi Ban kiểm soát; không lùi giai đoạn", async () => {
    await performAction(docId, { action: "advance", stage: "STAGE_MANAGER", at: day(8) }, actor);
    await performAction(docId, { action: "advance", stage: "STAGE_BKS", at: day(7) }, actor);
    const d = await load();
    assert.equal(d.status.code, "STAGE_BKS");
    await assert.rejects(() => performAction(docId, { action: "advance", stage: "STAGE_MANAGER", at: day(7) }, actor), /sau giai đoạn hiện tại/);
    assert.ok(allowedActions(d.status).includes("return"));
  });

  test("BKS trả với 2 lỗi -> chờ in ký lại, lần nộp 1 = RETURNED", async () => {
    const cats = await prisma.errorCategory.findMany({ include: { reasons: true }, orderBy: { order: "asc" } });
    await performAction(docId, {
      action: "return", at: day(6), requirement: "Bổ sung hồ sơ nghiệm thu",
      errors: [
        { categoryId: cats[3].id, reasonId: cats[3].reasons[2].id },
        { categoryId: cats[1].id, reasonId: cats[1].reasons[4].id, description: "Sai số liệu tổng hợp" },
      ],
    }, actor);
    const d = await load();
    assert.equal(d.status.code, "BKS_RETURNED");
    assert.equal(d.returnCount, 1);
    assert.equal(d.returns[0].errors.length, 2);
    assert.equal(d.returns[0].returnedByName, "Ban kiểm soát");
    assert.equal(d.submissions[0].result, "RETURNED");
    // Không xác nhận giai đoạn được nữa, chỉ in ký lại
    assert.deepEqual(allowedActions(d.status).filter((a) => ["advance", "submit"].includes(a)), ["submit"]);
  });

  test("in ký lại -> quay về Trình Phụ trách liên quan, lần trả trước được đóng", async () => {
    await performAction(docId, { action: "submit", at: day(5) }, actor);
    const d = await load();
    assert.equal(d.status.code, "STAGE_CHECK");
    assert.equal(d.submissionCount, 2);
    assert.equal(d.returns[0].fixStatus, "CLOSED");
    assert.ok(d.returns[0].errors.every((e) => e.resolved));
  });

  test("nguyên nhân lỗi không thuộc nhóm bị từ chối", async () => {
    const cats = await prisma.errorCategory.findMany({ include: { reasons: true }, orderBy: { order: "asc" } });
    await performAction(docId, { action: "advance", stage: "STAGE_BKS", at: day(4) }, actor);
    await assert.rejects(
      () => performAction(docId, { action: "return", at: day(4), errors: [{ categoryId: cats[0].id, reasonId: cats[2].reasons[0].id }] }, actor),
      /không thuộc nhóm/,
    );
  });

  test("xác nhận vượt giai đoạn: các giai đoạn bỏ qua có mốc cùng thời điểm", async () => {
    const d = await load();
    const round2 = d.activities.filter((a) => a.startedAt >= d.lastSubmittedAt!).map((a) => a.status?.code);
    // Các mốc cùng thời điểm: so theo thứ tự giai đoạn (CSDL không bảo đảm thứ tự trả về)
    const order = ["STAGE_CHECK", "STAGE_MANAGER", "STAGE_BKS"];
    assert.deepEqual((round2.filter(Boolean) as string[]).sort((a, b) => order.indexOf(a) - order.indexOf(b)), order);
  });

  test("BKS trả lần 2, in ký lại lần 3, BKS kiểm duyệt, chờ Lãnh đạo ký, Lãnh đạo đã ký", async () => {
    const cat = await prisma.errorCategory.findFirstOrThrow({ where: { code: "KH" } });
    await performAction(docId, { action: "return", at: day(3), errors: [{ categoryId: cat.id, customReason: "CĐT thay đổi yêu cầu" }] }, actor);
    await performAction(docId, { action: "submit", at: day(2) }, actor);
    await performAction(docId, { action: "advance", stage: "STAGE_CEO", at: day(1.5) }, actor);
    const w = await load();
    assert.equal(w.status.code, "STAGE_CEO", "BKS đã kiểm duyệt -> chờ Lãnh đạo ký");
    assert.equal(w.approvedAt, null, "chưa ký thì chưa hoàn thành");
    await performAction(docId, { action: "advance", stage: "CEO_SIGNED", at: day(1) }, actor);
    const d = await load();
    assert.equal(d.status.code, "CEO_SIGNED");
    assert.equal(d.returnCount, 2);
    assert.equal(d.submissionCount, 3);
    assert.ok(d.approvedAt && d.completedAt);
    assert.equal(d.submissions[2].result, "APPROVED");
    assert.deepEqual(allowedActions(d.status).filter((a) => ["advance", "return", "submit"].includes(a)), []);
    assert.ok(d.activities.filter((a) => !["NOTE", "UPDATE", "ATTACH"].includes(a.type)).every((a) => a.endedAt));
  });

  test("KPI: số hồ sơ bị trả, số lần trả, số lần in nộp", async () => {
    const docs = await prisma.document.findMany({
      where: { id: docId },
      select: {
        id: true, code: true, title: true, preparedDate: true, firstSubmittedAt: true, lastSubmittedAt: true, approvedAt: true, completedAt: true, returnCount: true, submissionCount: true,
        priority: true, lastActivityAt: true, departmentId: true, preparerId: true, currentHolderNote: true, projectText: true,
        status: { select: { name: true, color: true, category: true, code: true } }, type: { select: { id: true, name: true } },
        project: { select: { id: true, code: true, name: true } }, department: { select: { id: true, name: true, preparerConfirmMode: true } }, preparer: { select: { id: true, fullName: true, username: true } },
        currentHolder: { select: { fullName: true } }, currentDepartment: { select: { name: true } },
      },
    });
    const k = computeKpis(docs);
    assert.equal(k.returnedDocs, 1);
    assert.equal(k.totalReturns, 2);
    assert.equal(k.submissions, 3);
    assert.equal(k.resubmissions, 2);
    assert.equal(k.completed, 1);
    assert.equal(k.completionRate, 100);
  });

  test("báo cáo: không có thống kê theo công trình; tài khoản admin không nằm trong thống kê theo người, hồ sơ vẫn được đếm", async () => {
    const { fullName } = await prisma.user.findUniqueOrThrow({ where: { id: actor.id } });
    const user = actor as unknown as CurrentUser;
    const f = { personId: actor.id }; // có hồ sơ test: người lập là admin, bị trả 2 lần
    assert.equal("byProject" in (await dashboard(user, f)), false);
    const sum = await reportSummary(user, f);
    assert.ok(sum.kpis.total >= 1);
    assert.equal("byProject" in sum, false);
    assert.deepEqual((await reportStaff(user, f)).rows.filter((r) => r.name === fullName), []);
    const e = await errorAnalytics(user, f);
    assert.ok(e.summary.totalReturns >= 2, "tổng số lần trả vẫn tính hồ sơ của admin");
    assert.equal("byProject" in e, false);
    assert.ok(e.byDepartment.length >= 1);
    for (const rows of [e.byPreparer, e.byResponsible, e.recurringOnDoc, e.recurringByPerson]) assert.equal(JSON.stringify(rows).includes(fullName), false);
  });

  test("Quản trị viên hoàn lùi bước: từ Lãnh đạo đã ký lùi dần về đầu; BKS trả về lùi lại Ban kiểm soát", async () => {
    const back = (a: Actor = actor) => performAction(docId, { action: "step_back", note: "Xác nhận nhầm" }, a);
    const code = async () => (await load()).status.code;
    await assert.rejects(() => back({ ...actor, role: "MANAGER" }), /Chỉ Quản trị viên/);

    await back();
    let d = await load();
    assert.equal(d.status.code, "STAGE_CEO");
    assert.equal(d.approvedAt, null);
    assert.equal(d.completedAt, null);
    assert.equal(d.submissions.at(-1)?.result, "PENDING", "lần trình hiện tại trở lại đang chờ");
    await back();
    assert.equal(await code(), "STAGE_BKS");
    await back();
    assert.equal(await code(), "STAGE_MANAGER");
    await back();
    assert.equal(await code(), "STAGE_CHECK");
    await assert.rejects(() => back(), /Không thể thực hiện/, "giai đoạn đầu không lùi được nữa");

    // BKS trả về -> hoàn lùi: quay lại Ban kiểm soát, bỏ lần trả vừa ghi
    await performAction(docId, { action: "advance", stage: "STAGE_BKS" }, actor);
    const cat = await prisma.errorCategory.findFirstOrThrow({ where: { code: "ND" } });
    await performAction(docId, { action: "return", requirement: "Trả nhầm", errors: [{ categoryId: cat.id, customReason: "Trả nhầm" }] }, actor);
    const before = await load();
    assert.equal(before.status.code, "BKS_RETURNED");
    await back();
    d = await load();
    assert.equal(d.status.code, "STAGE_BKS");
    assert.equal(d.returnCount, before.returnCount - 1);
    assert.equal(d.returns.length, before.returns.length - 1, "lần trả nhầm đã được bỏ");
    assert.equal(d.submissions.at(-1)?.result, "PENDING");
  });

  test("phòng ban không có Phụ trách liên quan: in nộp chuyển thẳng Quản lý phòng ban", async () => {
    const dept = await prisma.department.create({ data: { code: "TEST-NOPTLQ", name: "Phòng test không có PTLQ" } });
    const src = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
    const doc = await createDocument(
      { docNumber: null, title: "Hồ sơ phòng không có PTLQ", typeId: src.typeId, projectId: src.projectId, contractorId: null, departmentId: dept.id, preparerId: actor.id, submitterId: null, recipientId: null, preparedDate: day(1), priority: 2, notes: null, customFields: null },
      actor,
      { isSample: true },
    );
    try {
      const r = await performAction(doc.id, { action: "submit" }, actor);
      const d = await prisma.document.findUniqueOrThrow({ where: { id: doc.id }, include: { status: true } });
      assert.equal(d.status.code, "STAGE_MANAGER");
      assert.match(r.summary, /phòng ban không có Phụ trách liên quan/);
    } finally {
      await prisma.document.delete({ where: { id: doc.id } });
      await prisma.department.delete({ where: { id: dept.id } });
    }
  });

  test("không được thực hiện thao tác ở thời điểm tương lai", async () => {
    await assert.rejects(() => performAction(docId, { action: "note", note: "x", at: new Date(Date.now() + 86_400_000) }, actor), /tương lai/);
  });
});
