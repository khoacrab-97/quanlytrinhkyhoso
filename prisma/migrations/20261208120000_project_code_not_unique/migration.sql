-- Mã công trình có thể trùng (nhiều hạng mục), chỉ không trùng cả Mã và Tên
DROP INDEX "Project_code_key";
CREATE UNIQUE INDEX "Project_code_name_key" ON "Project"("code", "name");
