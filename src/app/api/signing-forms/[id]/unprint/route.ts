import { handler, clientIp } from "@/server/api";
import { unprintForm } from "@/server/signingForms";

/** Hoàn về soạn phiếu: người tạo phiếu bỏ lần nộp trình để sửa nội dung, khi hồ sơ chưa tới Ban kiểm soát */
export const POST = handler<{ id: string }>(async ({ req, user, params }) => unprintForm(user, params.id, clientIp(req)));
