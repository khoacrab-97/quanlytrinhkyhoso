-- Loại hồ sơ áp dụng cho nhiều phòng ban (trống: dùng chung cho mọi phòng ban); chuyển phòng ban đang gán sang danh sách
ALTER TABLE "DocumentType" ADD COLUMN "departmentIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
UPDATE "DocumentType" SET "departmentIds" = ARRAY["departmentId"] WHERE "departmentId" IS NOT NULL;
ALTER TABLE "DocumentType" DROP CONSTRAINT "DocumentType_departmentId_fkey";
ALTER TABLE "DocumentType" DROP COLUMN "departmentId";
