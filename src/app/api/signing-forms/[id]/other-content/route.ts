import { z } from "zod";
import { handler, parseBody, clientIp } from "@/server/api";
import { updateOtherContent } from "@/server/signingForms";

/** Phiếu đã in: cập nhật ô Nội dung khác */
export const PATCH = handler<{ id: string }>(async ({ req, user, params }) => {
  const { otherContent } = await parseBody(req, z.object({ otherContent: z.string().trim().max(2000) }));
  await updateOtherContent(user, params.id, otherContent, clientIp(req));
  return { ok: true };
});
