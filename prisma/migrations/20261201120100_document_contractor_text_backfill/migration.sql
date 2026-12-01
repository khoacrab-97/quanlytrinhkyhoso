-- Hồ sơ đã tạo trước đây với CĐT / NCC / thầu phụ nhập tay: lấy tên từ phiếu mới nhất của hồ sơ
-- (bỏ qua khi tên trùng Chủ đầu tư của công trình đã chọn)
UPDATE "Document" d
SET "contractorText" = f.p
FROM (
  SELECT DISTINCT ON ("documentId") "documentId", nullif(btrim(content->>'partnerName'), '') AS p
  FROM "SigningForm"
  ORDER BY "documentId", "resubmitNo" DESC
) f
WHERE d.id = f."documentId"
  AND d."contractorId" IS NULL
  AND d."contractorText" IS NULL
  AND f.p IS NOT NULL
  AND f.p NOT LIKE '…%'
  AND f.p IS DISTINCT FROM (SELECT investor FROM "Project" WHERE id = d."projectId");
