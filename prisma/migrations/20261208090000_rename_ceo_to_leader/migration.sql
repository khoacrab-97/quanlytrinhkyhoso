-- Đổi tên bước Tổng Giám Đốc thành Lãnh đạo (chỉ đổi khi tên còn là tên mặc định, giữ tên Quản trị viên đã tự sửa)
UPDATE "public"."DocumentStatus" SET "name" = 'Chờ Lãnh đạo ký' WHERE "code" = 'STAGE_CEO' AND "name" = 'Chờ TGĐ ký';
UPDATE "public"."DocumentStatus" SET "name" = 'Lãnh đạo đã ký' WHERE "code" = 'CEO_SIGNED' AND "name" = 'TGĐ đã ký';
