-- Hồ sơ bắt buộc có dự án / công trình: chọn trong danh mục hoặc tên nhập tay
ALTER TABLE "Document" ADD CONSTRAINT "Document_project_required" CHECK ("projectId" IS NOT NULL OR btrim(coalesce("projectText", '')) <> '');
