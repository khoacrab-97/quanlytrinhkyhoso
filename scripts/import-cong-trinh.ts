// Nhập danh mục Công trình/Dự án và Chủ đầu tư từ file Excel (cột: Chủ đầu tư | Mã công trình | Tên công trình).
//   npx tsx scripts/import-cong-trinh.ts "D:\danh-sach-cong-trinh.xlsx" --dry-run   (xem trước, không ghi)
//   npx tsx scripts/import-cong-trinh.ts "D:\danh-sach-cong-trinh.xlsx"
// Chạy lại nhiều lần được: Chủ đầu tư khớp theo tên (bỏ qua hoa/thường, khoảng trắng, kiểu dấu gạch),
// công trình khớp theo mã (có rồi thì cập nhật tên và chủ đầu tư).
import ExcelJS from "exceljs";
import { prisma } from "../src/lib/prisma";

/** Mã công trình thiếu trong file -> mã đặt sẵn (theo tên công trình) */
const MISSING_CODES: Record<string, string> = {
  "Xây dựng Đường sắt Đô thị TP.Hồ Chí Minh tuyến Bến Thành- Suối Tiên (Gói thầu 2: Xây dựng trên cao & Depot)": "BDS-BTST",
};

const clean = (s: string) => s.replace(/\s*\n\s*/g, " - ").replace(/\s+/g, " ").trim();
const nameKey = (s: string) => clean(s).replace(/[–—]/g, "-").replace(/\s*-\s*/g, "-").toLowerCase();
/** Mã theo quy tắc của app: chỉ chữ không dấu, số, . _ - (tối đa 30 ký tự) */
const toCode = (s: string) =>
  clean(s).replace(/[đĐ]/g, (c) => (c === "đ" ? "d" : "D")).normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\s*-\s*/g, "-").replace(/\s+/g, "-").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 30);

function cellText(v: ExcelJS.CellValue): string {
  if (v == null) return "";
  if (typeof v === "object") {
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("result" in v) return String(v.result ?? "");
    if ("text" in v) return String(v.text);
  }
  return String(v);
}

async function main() {
  const file = process.argv[2];
  const dry = process.argv.includes("--dry-run");
  if (!file) throw new Error('Cách dùng: npx tsx scripts/import-cong-trinh.ts "<đường dẫn file .xlsx>" [--dry-run]');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];

  const rows: { investor: string; code: string; name: string }[] = [];
  ws.eachRow((row, i) => {
    if (i === 1) return; // dòng tiêu đề
    const investor = clean(cellText(row.getCell(1).value));
    const name = clean(cellText(row.getCell(3).value));
    if (!name) return;
    const rawCode = cellText(row.getCell(2).value);
    const code = rawCode.trim() ? toCode(rawCode) : MISSING_CODES[name];
    if (!code) throw new Error(`Dòng ${i}: thiếu mã công trình cho "${name}"`);
    if (rawCode.trim() && code !== rawCode.trim()) console.log(`  mã "${rawCode.trim()}" -> ${code}`);
    if (!rawCode.trim()) console.log(`  dòng ${i} chưa có mã -> đặt ${code}`);
    rows.push({ investor, code, name });
  });
  const dupCode = rows.map((r) => r.code).find((c, i, a) => a.indexOf(c) !== i);
  if (dupCode) throw new Error(`Mã công trình bị trùng trong file: ${dupCode}`);

  // Chủ đầu tư: dùng mục đã có (cùng tên) hoặc tạo mới với mã CDT-001, CDT-002...
  const existing = await prisma.contractor.findMany({ select: { id: true, code: true, name: true, kind: true } });
  const byName = new Map(existing.map((c) => [nameKey(c.name), c]));
  let seq = Math.max(0, ...existing.map((c) => Number(c.code.match(/^CDT-(\d+)$/)?.[1] ?? 0)));
  const investorId = new Map<string, string>();
  let created = 0, reclassified = 0;
  for (const inv of [...new Set(rows.map((r) => r.investor).filter(Boolean))]) {
    const found = byName.get(nameKey(inv));
    if (found) {
      if (found.kind !== "INVESTOR") {
        console.log(`  "${found.name}" (${found.code}) đổi phân loại ${found.kind} -> Chủ đầu tư`);
        if (!dry) await prisma.contractor.update({ where: { id: found.id }, data: { kind: "INVESTOR" } });
        reclassified++;
      }
      investorId.set(inv, found.id);
      continue;
    }
    const code = `CDT-${String(++seq).padStart(3, "0")}`;
    console.log(`  + Chủ đầu tư ${code}: ${inv}`);
    const id = dry ? code : (await prisma.contractor.create({ data: { code, name: inv, kind: "INVESTOR" } })).id;
    byName.set(nameKey(inv), { id, code, name: inv, kind: "INVESTOR" });
    investorId.set(inv, id);
    created++;
  }

  // Công trình: tạo mới hoặc cập nhật theo mã
  const projects = new Map((await prisma.project.findMany({ select: { code: true } })).map((p) => [p.code, true]));
  let pNew = 0, pUpd = 0;
  for (const r of rows) {
    const data = { name: r.name, investorId: r.investor ? investorId.get(r.investor)! : null, investor: r.investor || null };
    if (projects.has(r.code)) pUpd++; else pNew++;
    if (!dry) await prisma.project.upsert({ where: { code: r.code }, update: data, create: { code: r.code, ...data } });
  }
  console.log(`${dry ? "[XEM TRƯỚC] " : ""}Chủ đầu tư: thêm ${created}, đổi phân loại ${reclassified}. Công trình: thêm ${pNew}, cập nhật ${pUpd}.`);
}

main()
  .catch((e) => { console.error("✖", (e as Error).message); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
