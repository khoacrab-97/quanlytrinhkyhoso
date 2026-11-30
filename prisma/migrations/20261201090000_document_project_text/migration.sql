-- Hồ sơ có thể nhập tay tên dự án / công trình ngoài danh mục
ALTER TABLE "Document" ALTER COLUMN "projectId" DROP NOT NULL;
ALTER TABLE "Document" ADD COLUMN "projectText" TEXT;
