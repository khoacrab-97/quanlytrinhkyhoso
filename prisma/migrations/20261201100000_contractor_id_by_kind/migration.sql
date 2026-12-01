-- ID của CĐT / NCC / thầu phụ: CDT-001, NCC-001, TP-001 (đếm riêng từng phân loại).
-- Mục đã đúng dạng giữ thứ tự cũ, các mục khác xếp sau theo ngày tạo.
CREATE TEMP TABLE contractor_new_code AS
SELECT id,
       p || '-' || lpad(rn::text, greatest(3, length(rn::text)), '0') AS code
FROM (
  SELECT id, p,
         row_number() OVER (PARTITION BY p ORDER BY (code ~ ('^' || p || '-[0-9]+$')) DESC, code, "createdAt") AS rn
  FROM (
    SELECT id, code, "createdAt",
           CASE kind WHEN 'INVESTOR' THEN 'CDT' WHEN 'SUPPLIER' THEN 'NCC' ELSE 'TP' END AS p
    FROM "Contractor"
  ) k
) r;

-- Đổi qua mã tạm trước để không vướng ràng buộc mã duy nhất khi hoán đổi
UPDATE "Contractor" SET code = '__tmp_' || id;
UPDATE "Contractor" c SET code = n.code FROM contractor_new_code n WHERE c.id = n.id;
DROP TABLE contractor_new_code;
