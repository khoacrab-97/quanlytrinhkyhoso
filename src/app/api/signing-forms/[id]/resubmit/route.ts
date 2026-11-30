import { z } from "zod";
import { handler, parseBody, clientIp } from "@/server/api";
import { resubmitForm } from "@/server/signingForms";

/** Trình ký lại: số lần do hệ thống tự tính; lý do bắt buộc từ lần trình lại thứ 2 (kiểm tra trong resubmitForm) */
export const POST = handler<{ id: string }>(async ({ req, user, params }) => {
  const body = await parseBody(req, z.object({
    reason: z.string().trim().max(2000).default(""),
  }));
  const f = await resubmitForm(user, params.id, body, clientIp(req));
  return { id: f.id, code: f.code, resubmitNo: f.resubmitNo };
});
