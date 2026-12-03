-- Tên Công trình / CĐT / NCC / thầu phụ nhập ngoài danh mục: ghi nhận lần đầu, Quản trị viên xem xét
CREATE TABLE "OffCatalogName" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "documentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "OffCatalogName_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OffCatalogName_kind_name_key" ON "OffCatalogName"("kind", "name");

ALTER TABLE "OffCatalogName" ADD CONSTRAINT "OffCatalogName_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Ghi nhận các tên nhập tay đang có trên hồ sơ (chưa có trong danh mục), mỗi tên một dòng theo hồ sơ sớm nhất
INSERT INTO "OffCatalogName" ("id", "kind", "name", "documentId", "createdAt")
SELECT DISTINCT ON (lower(btrim(d."projectText"))) 'oc' || md5(d."id" || 'project'), 'project', btrim(d."projectText"), d."id", d."createdAt"
FROM "Document" d
WHERE d."deletedAt" IS NULL AND btrim(coalesce(d."projectText", '')) <> ''
  AND NOT EXISTS (SELECT 1 FROM "Project" p WHERE lower(btrim(p."name")) = lower(btrim(d."projectText")))
ORDER BY lower(btrim(d."projectText")), d."createdAt";

INSERT INTO "OffCatalogName" ("id", "kind", "name", "documentId", "createdAt")
SELECT DISTINCT ON (lower(btrim(d."contractorText"))) 'oc' || md5(d."id" || 'contractor'), 'contractor', btrim(d."contractorText"), d."id", d."createdAt"
FROM "Document" d
WHERE d."deletedAt" IS NULL AND btrim(coalesce(d."contractorText", '')) <> ''
  AND NOT EXISTS (SELECT 1 FROM "Contractor" c WHERE lower(btrim(c."name")) = lower(btrim(d."contractorText")))
ORDER BY lower(btrim(d."contractorText")), d."createdAt";
