import { handler, clientIp } from "@/server/api";
import { confirmPrint } from "@/server/signingForms";

/** Xác nhận đã in (lần đầu hoặc in lại khi hồ sơ chưa chuyển sang Ban kiểm soát) */
export const POST = handler<{ id: string }>(async ({ req, user, params }) => confirmPrint(user, params.id, clientIp(req)));
