-- Chế độ xác nhận các bước trình ký theo từng phòng ban (trước đây là một cấu hình chung cho mọi phòng ban)
-- "0": người có thẩm quyền tự xác nhận; "1": người lập xác nhận thay PTLQ / QLPB; "2": người lập xác nhận tất cả các bước
ALTER TABLE "Department" ADD COLUMN "preparerConfirmMode" TEXT NOT NULL DEFAULT '0';

-- Giữ nguyên hành vi hiện tại: phòng ban nhận chế độ chung đang dùng, rồi bỏ cấu hình chung
UPDATE "Department" SET "preparerConfirmMode" = s."value"
FROM "SystemSetting" s
WHERE s."key" = 'approval.preparerConfirm' AND s."value" IN ('1', '2');

DELETE FROM "SystemSetting" WHERE "key" = 'approval.preparerConfirm';
