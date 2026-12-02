-- Loại hồ sơ thuộc phòng ban (trống: dùng chung cho mọi phòng ban)
ALTER TABLE "DocumentType" ADD COLUMN "departmentId" TEXT;

ALTER TABLE "DocumentType" ADD CONSTRAINT "DocumentType_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;
