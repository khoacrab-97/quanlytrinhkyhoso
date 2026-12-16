-- Phân loại công trình: Duy tu - Bảo dưỡng / Thi công / Vận hành công ty (công trình cũ để trống, phân loại thủ công)
CREATE TYPE "ProjectKind" AS ENUM ('MAINTENANCE', 'CONSTRUCTION', 'OPERATION');
ALTER TABLE "Project" ADD COLUMN "kind" "ProjectKind";
