// Mã trạng thái hệ thống - logic nghiệp vụ tham chiếu theo mã, tên hiển thị có thể đổi trong danh mục.
export const STATUS = {
  PREPARING: "PREPARING", // Đang soạn phiếu (chưa in)
  STAGE_CHECK: "STAGE_CHECK", // GĐ1: Trình Phụ trách liên quan (đã in, đã nộp)
  STAGE_MANAGER: "STAGE_MANAGER", // GĐ2: Quản lý phòng ban ký duyệt
  STAGE_BKS: "STAGE_BKS", // GĐ3: Ban kiểm soát
  STAGE_CEO: "STAGE_CEO", // GĐ4: BKS đã kiểm duyệt, chờ Lãnh đạo ký
  CEO_SIGNED: "CEO_SIGNED", // GĐ5: Lãnh đạo đã ký (kết thúc)
  BKS_RETURNED: "BKS_RETURNED", // Ban kiểm soát trả về - phải in ký lại, quay về GĐ1
  CANCELLED: "CANCELLED", // Đã hủy
} as const;

/** Dòng hồ sơ do chính mình tạo (nhân viên thuần): vạch màu bên trái + chữ đậm, giữ nguyên nền theo bước */
export const MINE_ROW = "font-semibold [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-brand-500";

/** Nền dòng hồ sơ theo bước (Theo dõi trình ký, Quản lý hồ sơ) - màu nhạt để không làm tối nội dung; màu đặc để cột ghim không bị lộ nội dung bên dưới */
export const STATUS_ROW_BG: Record<string, string> = {
  // Nền = 60% màu (-100, xám -200) pha trắng; rê chuột đậm hơn một bậc (-200, xám -300)
  [STATUS.PREPARING]: "bg-[color-mix(in_oklab,var(--color-slate-200)_60%,white)] hover:bg-slate-300",
  [STATUS.STAGE_CHECK]: "bg-[color-mix(in_oklab,var(--color-blue-100)_60%,white)] hover:bg-blue-200",
  [STATUS.STAGE_MANAGER]: "bg-[color-mix(in_oklab,var(--color-blue-100)_60%,white)] hover:bg-blue-200",
  [STATUS.STAGE_BKS]: "bg-[color-mix(in_oklab,var(--color-violet-100)_60%,white)] hover:bg-violet-200",
  [STATUS.BKS_RETURNED]: "bg-[color-mix(in_oklab,var(--color-red-100)_60%,white)] hover:bg-red-200",
  [STATUS.CEO_SIGNED]: "bg-[color-mix(in_oklab,var(--color-green-100)_60%,white)] hover:bg-green-200",
};

/** Đang ở Ban kiểm soát / chờ Lãnh đạo ký: người lập không được rút hồ sơ về trình lại; chỉ trình ký lại khi BKS trả về hoặc Lãnh đạo đã ký */
export const NO_WITHDRAW_STAGES: string[] = [STATUS.STAGE_BKS, STATUS.STAGE_CEO];
export const noWithdrawMessage = (statusName: string) =>
  `Hồ sơ đang ở bước "${statusName}": người lập không được rút về trình lại. Chỉ trình ký lại khi Ban kiểm soát trả về hoặc Lãnh đạo đã ký.`;

/**
 * Các giai đoạn cố định sau khi in phiếu. Người lập xác nhận tới giai đoạn nào thì ghi thời điểm lúc xác nhận.
 * label: hồ sơ đang ở giai đoạn; done: nội dung hiển thị khi xác nhận (mốc đạt được để vào giai đoạn này).
 */
export const STAGES = [
  { code: STATUS.STAGE_CHECK, label: "Trình Phụ trách liên quan", done: "Đã nộp (in phiếu)" },
  { code: STATUS.STAGE_MANAGER, label: "Quản lý phòng ban ký duyệt", done: "Phụ trách liên quan - Đã kiểm tra" },
  { code: STATUS.STAGE_BKS, label: "Ban kiểm soát", done: "Quản lý phòng ban - Đã phê duyệt" },
  { code: STATUS.STAGE_CEO, label: "Chờ Lãnh đạo ký", done: "Ban kiểm soát - Đã kiểm duyệt" },
  { code: STATUS.CEO_SIGNED, label: "Lãnh đạo đã ký", done: "Lãnh đạo - Đã ký" },
] as const;
/** Danh mục được ủy quyền THÊM MỚI cho người dùng (trang Danh mục); các danh mục khác thuộc Quản trị hệ thống */
export const DELEGABLE_CATALOGS = {
  projects: "Công trình / dự án",
  documentTypes: "Loại hồ sơ",
  contractors: "CĐT / NCC / thầu phụ",
  errorCategories: "Nhóm lỗi",
  errorReasons: "Nguyên nhân trả hồ sơ",
} as const;
export type DelegableCatalog = keyof typeof DELEGABLE_CATALOGS;

/** Nút xác nhận của người có thẩm quyền ở từng giai đoạn (theo trạng thái hiện tại của hồ sơ) */
export const STAGE_CONFIRM_LABEL: Record<string, string> = {
  [STATUS.STAGE_CHECK]: "Xác nhận đã kiểm tra",
  [STATUS.STAGE_MANAGER]: "Phê duyệt",
  [STATUS.STAGE_BKS]: "Kiểm duyệt",
  [STATUS.STAGE_CEO]: "Xác nhận Lãnh đạo đã ký",
};
export type StageCode = (typeof STAGES)[number]["code"];
export const stageIndex = (code: string | null | undefined) => STAGES.findIndex((s) => s.code === code);

export const CATEGORY_LABELS: Record<string, string> = {
  DRAFT: "Đang soạn phiếu",
  SUBMITTED: "Đã nộp - Phụ trách liên quan",
  REVIEWING: "Đang ký duyệt (QL phòng ban / BKS / chờ Lãnh đạo ký)",
  RETURNED: "BKS trả về - chờ in ký lại",
  REVISING: "Đang chỉnh sửa",
  APPROVED: "Đã ký duyệt",
  COMPLETED: "Lãnh đạo đã ký",
  CANCELLED: "Đã hủy",
};

/** Nhóm trạng thái coi là đã kết thúc xử lý */
export const CLOSED_CATEGORIES = ["APPROVED", "COMPLETED", "CANCELLED"] as const;
/** Nhóm trạng thái đang nằm ở bên nhận ký */
export const IN_REVIEW_CATEGORIES = ["SUBMITTED", "REVIEWING"] as const;

export const FIX_STATUS_LABELS: Record<string, string> = {
  OPEN: "Chưa xử lý",
  IN_PROGRESS: "Đang chỉnh sửa",
  FIXED: "Đã sửa, chờ trình lại",
  CLOSED: "Đã trình lại / Đóng",
};

export const ACTIVITY_LABELS: Record<string, string> = {
  CREATE: "Lập hồ sơ",
  UPDATE: "Cập nhật thông tin",
  SUBMIT: "In phiếu & nộp trình ký",
  RESUBMIT: "In ký lại & nộp lại",
  FORWARD: "Xác nhận giai đoạn",
  RETURN: "Ban kiểm soát trả về",
  START_REVISION: "Bắt đầu chỉnh sửa",
  FINISH_REVISION: "Hoàn thành chỉnh sửa",
  APPROVE: "Lãnh đạo đã ký",
  COMPLETE: "Hoàn thành quy trình",
  CANCEL: "Hủy hồ sơ",
  STATUS_CHANGE: "Đổi trạng thái",
  NOTE: "Ghi chú",
  ATTACH: "Đính kèm file",
};

export const PRIORITY_LABELS: Record<number, string> = { 1: "Gấp", 2: "Bình thường", 3: "Thấp" };

/** Tài khoản admin gốc ("Quản trị hệ thống"): không phải nhân sự, không nằm trong thống kê theo người */
export const ADMIN_USERNAME = "admin";

/** Tên dự án / công trình của hồ sơ: theo danh mục, hoặc tên nhập tay ngoài danh mục */
export function projectLabel(d: { project?: { code: string; name: string } | null; projectText?: string | null }) {
  return d.project ? `${d.project.code} - ${d.project.name}` : d.projectText || "—";
}

/** Cấu hình mặc định (có thể sửa trong Quản trị hệ thống > Cấu hình) */
/** Chế độ xác nhận các bước trình ký, chọn riêng cho từng phòng ban (Quản trị → Cấu hình) */
export const PREPARER_CONFIRM_MODES = {
  "0": "Người có thẩm quyền tự bấm xác nhận (PTLQ, QLPB, Ban kiểm soát)",
  "1": "Người lập xác nhận thay PTLQ / QLPB",
  "2": "Người lập xác nhận tất cả các bước (PTLQ, QLPB, Ban kiểm soát kiểm duyệt / trả về, Lãnh đạo đã ký)",
  "3": "In xong người lập bấm Đã chuyển BKS (bỏ qua PTLQ, QLPB)",
} as const;
/** Chế độ "3": in xong hồ sơ dừng ở giai đoạn đầu (vẫn in lại / trình ký lại được), người lập bấm "Đã chuyển BKS" thì tới Ban kiểm soát */
export const TO_BKS = { label: "Đã chuyển BKS", done: "Đã chuyển Ban kiểm soát", waiting: "Chờ chuyển Ban kiểm soát", who: "Người lập (bấm Đã chuyển BKS)" } as const;
export const waitsToBks = (mode: string | null | undefined, statusCode: string) => mode === "3" && statusCode === STATUS.STAGE_CHECK;
/** Nhãn trạng thái hiển thị: phòng ban chế độ "3" ở giai đoạn đầu thì là "Chờ chuyển Ban kiểm soát" thay cho "Trình Phụ trách liên quan" */
export const shownStatus = <T extends { code: string; name: string }>(s: T, mode: string | null | undefined): T =>
  waitsToBks(mode, s.code) ? { ...s, name: TO_BKS.waiting } : s;

export const DEFAULT_SETTINGS: Record<string, { value: string; label: string }> = {
};

export const ALLOWED_UPLOAD_EXT = [
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".csv", ".txt",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".dwg", ".dxf", ".zip", ".rar", ".7z",
];
