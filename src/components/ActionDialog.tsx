"use client";
// Hộp thoại thao tác trên hồ sơ: xác nhận giai đoạn (người có thẩm quyền), Ban kiểm soát trả về, hủy, đổi trạng thái, ghi chú.
// Thời điểm luôn ghi nhận theo giờ máy chủ lúc bấm xác nhận.
import { useEffect, useState } from "react";
import { api, useLookups } from "@/lib/client";
import { STAGE_CONFIRM_LABEL, STAGES, STATUS, stageIndex, TO_BKS } from "@/lib/constants";
import { Button, ErrorBox, Field, Modal, Select, useToast } from "./ui";

export const ACTION_META: Record<string, { label: string; variant: "primary" | "secondary" | "danger" | "success" | "warning"; desc: string }> = {
  advance: { label: "Xác nhận giai đoạn", variant: "primary", desc: "Xác nhận hồ sơ đã qua giai đoạn thuộc thẩm quyền của bạn. Thời điểm được ghi nhận đúng lúc bạn bấm xác nhận." },
  return: { label: "Trả về", variant: "danger", desc: "Ban kiểm soát trả hồ sơ: chọn một hoặc nhiều nhóm lỗi và nhập nội dung lỗi. Người lập sẽ sửa, Trình ký lại và in ký lại; hồ sơ quay về giai đoạn đầu." },
  cancel: { label: "Hủy hồ sơ", variant: "danger", desc: "Hủy hồ sơ. Lịch sử vẫn được giữ nguyên." },
  change_status: { label: "Đổi trạng thái", variant: "secondary", desc: "Đổi trạng thái ngoài luồng chuẩn (chỉ Quản lý/Quản trị). Bắt buộc ghi lý do." },
  change_stage: { label: "Đổi trạng thái", variant: "secondary", desc: "Người tạo hồ sơ lùi bước khi hồ sơ chưa tới Ban kiểm soát (tiến thì bấm xác nhận như bình thường). Ban kiểm soát đổi trong phạm vi BKS đã kiểm duyệt và Lãnh đạo đã ký. Không bắt buộc ghi lý do." },
  note: { label: "Thêm ghi chú", variant: "secondary", desc: "Ghi chú vào lịch sử của hồ sơ." },
  step_back: { label: "Hoàn lùi bước", variant: "warning", desc: "Quản trị viên đưa hồ sơ về giai đoạn trình ký trước đó (vd xác nhận nhầm). Hồ sơ BKS trả về thì quay lại Ban kiểm soát và bỏ lần trả đó. Bắt buộc ghi lý do, lưu vào lịch sử hồ sơ." },
};

/** Giai đoạn hồ sơ sẽ quay về khi hoàn lùi */
const STEP_BACK_TO: Record<string, string> = { STAGE_MANAGER: "STAGE_CHECK", STAGE_BKS: "STAGE_MANAGER", STAGE_CEO: "STAGE_BKS", CEO_SIGNED: "STAGE_CEO", BKS_RETURNED: "STAGE_BKS" };

/** Trạng thái đích của Đổi trạng thái theo giai đoạn */
const STAGE_CHANGE_LABEL: Record<string, string> = {
  STAGE_CHECK: "Lùi về Trình Phụ trách liên quan",
  STAGE_CEO: "Ban kiểm soát đã kiểm duyệt (chờ Lãnh đạo ký)",
  CEO_SIGNED: "Lãnh đạo đã ký",
};

export type ActionDoc = { id: string; code?: string; title?: string; status: { code: string; name?: string } };

/** targets: trạng thái được đổi sang (Đổi trạng thái theo giai đoạn); toBks: chế độ "3", xác nhận là Đã chuyển BKS */
export function ActionDialog({ action, doc, targets = [], toBks = false, onClose, onDone }: { action: string | null; doc: ActionDoc; targets?: string[]; toBks?: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { data: lk } = useLookups();
  const [f, setF] = useState<Record<string, string>>({});
  /** Nhóm lỗi Ban kiểm soát chọn khi trả về (chọn được nhiều nhóm) */
  const [cats, setCats] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const next = toBks ? { code: STATUS.STAGE_BKS, done: TO_BKS.done } : STAGES[stageIndex(doc.status.code) + 1];

  useEffect(() => {
    if (!action) return;
    setErr(null);
    setF({});
    setCats([]);
  }, [action, doc]);

  if (!action || !lk) return null;
  const meta = ACTION_META[action];
  const title = action === "advance" ? (toBks ? TO_BKS.label : STAGE_CONFIRM_LABEL[doc.status.code]) ?? meta.label : meta.label;
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const n = (k: string) => f[k] || null;
      let body: Record<string, unknown> = { action, note: n("note") };
      if (action === "advance") body = { ...body, stage: next?.code };
      if (action === "return") {
        if (!cats.length) throw new Error("Chọn ít nhất một nhóm lỗi");
        if (!f.note?.trim()) throw new Error("Nhập nội dung lỗi");
        body = { action, requirement: f.note.trim(), errors: cats.map((categoryId) => ({ categoryId, customReason: f.note.trim() })) };
      }
      if (action === "change_status") body = { ...body, statusId: f.statusId };
      if (action === "change_stage") {
        if (!f.stage) throw new Error("Chọn trạng thái mới");
        body = { ...body, stage: f.stage };
      }
      const r = await api<{ summary: string }>(`/api/documents/${doc.id}/actions`, { method: "POST", json: body });
      toast("success", r.summary || "Đã cập nhật");
      onDone();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={title} size="md" footer={<><Button variant="secondary" onClick={onClose}>Hủy</Button><Button variant={meta.variant} loading={busy} onClick={run}>{action === "advance" ? title : meta.label}</Button></>}>
      {(doc.code || doc.title) && <p className="mb-2 text-sm font-medium text-slate-800">{doc.code} {doc.title && `· ${doc.title}`}</p>}
      <p className="mb-4 rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">{meta.desc}</p>
      <div className="grid gap-3 md:grid-cols-2">
        {action === "advance" && next && (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm md:col-span-2">
            Ghi nhận: <b>{next.done}</b>
            {/* Ban kiểm soát kiểm duyệt thì ghi nhận luôn Lãnh đạo đã ký */}
            {doc.status.code === STATUS.STAGE_BKS && <>, <b>{STAGES[STAGES.length - 1].done}</b></>}
          </p>
        )}

        {action === "return" && (
          <Field label="Nhóm lỗi" required className="md:col-span-2">
            <div className="scroll-thin grid max-h-48 gap-1 overflow-y-auto rounded-md border border-slate-200 p-2 sm:grid-cols-2">
              {lk.errorCategories.map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={cats.includes(c.id)} onChange={(e) => setCats((x) => (e.target.checked ? [...x, c.id] : x.filter((id) => id !== c.id)))} />
                  {c.name}
                </label>
              ))}
            </div>
          </Field>
        )}

        {action === "step_back" && STEP_BACK_TO[doc.status.code] && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm md:col-span-2">
            Quay về: <b>{STAGES[stageIndex(STEP_BACK_TO[doc.status.code])]?.label}</b>
          </p>
        )}

        {action === "change_stage" && (
          <Field label="Trạng thái mới" required className="md:col-span-2"><Select value={f.stage ?? ""} onChange={(e) => set("stage", e.target.value)} placeholder="— Chọn —" options={targets.map((c) => ({ value: c, label: STAGE_CHANGE_LABEL[c] ?? c }))} /></Field>
        )}

        {action === "change_status" && (
          <Field label="Trạng thái mới" required><Select value={f.statusId ?? ""} onChange={(e) => set("statusId", e.target.value)} placeholder="— Chọn —" options={lk.statuses.map((s) => ({ value: s.id, label: s.name }))} /></Field>
        )}

        <Field
          label={action === "return" ? "Nội dung lỗi / yêu cầu sửa" : action === "cancel" || action === "change_status" || action === "change_stage" || action === "step_back" ? "Lý do" : action === "note" ? "Nội dung ghi chú" : "Ghi chú"}
          required={["return", "cancel", "change_status", "note", "step_back"].includes(action)}
          className="md:col-span-2"
        >
          <textarea className="input" rows={action === "return" ? 3 : 2} value={f.note ?? ""} onChange={(e) => set("note", e.target.value)} />
        </Field>
      </div>
      <div className="mt-3"><ErrorBox error={err} /></div>
    </Modal>
  );
}
