// Kiểm thử đăng nhập: mỗi tài khoản chỉ đăng nhập một nơi, máy đăng nhập sau làm phiên máy trước bị thu hồi.
// Gọi thẳng route đăng nhập (có import "server-only") nên chạy với --conditions=react-server (xem script test).
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { SESSION_COOKIE, verifySession } from "../src/lib/token";
import { POST as login } from "../src/app/api/auth/login/route";

process.env.AUTH_SECRET ||= "test-secret-test-secret-test-secret-1234";

const username = `t${Date.now().toString(36)}.auth`;
const password = "Mat-khau-thu-1";
let userId = "";

after(async () => {
  await prisma.auditLog.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

/** Đăng nhập như một máy, trả về phiên (token) máy đó nhận được */
async function signIn() {
  const res = await login(new NextRequest("http://localhost/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }), headers: { "content-type": "application/json" } }));
  assert.equal(res.status, 200);
  return verifySession(res.cookies.get(SESSION_COOKIE)?.value);
}
/** Phiên còn hiệu lực khi phiên bản phiên khớp CSDL (cùng quy tắc với getCurrentUser) */
const valid = async (s: Awaited<ReturnType<typeof signIn>>) =>
  !!s && (await prisma.user.findUniqueOrThrow({ where: { id: s.sub } })).sessionVersion === s.ver;

describe("Đăng nhập một nơi", () => {
  test("Máy khác đăng nhập thì phiên ở máy đang dùng bị đăng xuất", async () => {
    const u = await prisma.user.create({ data: { username, fullName: "Test đăng nhập", passwordHash: await bcrypt.hash(password, 4), role: "STAFF", dataScope: "OWN" } });
    userId = u.id;
    const mayA = await signIn();
    assert.equal(await valid(mayA), true, "máy A đăng nhập được");
    const mayB = await signIn();
    assert.equal(await valid(mayB), true, "máy B đăng nhập được");
    assert.equal(await valid(mayA), false, "máy A bị đăng xuất khi máy B đăng nhập");
  });
});
