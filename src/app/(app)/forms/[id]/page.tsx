"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, Lock, Pencil, Printer, RotateCcw, Trash2, Undo2 } from "lucide-react";
import { api, AUTO_REFRESH, isTemporaryError, useApi } from "@/lib/client";
import { fmtDateTime } from "@/lib/dates";
import { STAGE_CONFIRM_LABEL, STAGES, stageIndex, TO_BKS } from "@/lib/constants";
import { ActionDialog, type ActionDoc } from "@/components/ActionDialog";
import { SigningSheet, type SheetContent } from "@/components/SigningSheet";
import { useMe } from "@/components/AppShell";
import { Badge, Button, Card, cx, ErrorBox, Field, Modal, Spinner, StatusBadge, useConfirm, useToast } from "@/components/ui";

type Data = {
  form: {
    id: string; code: string; status: "DRAFT" | "PRINTED"; resubmitNo: number; resubmitReason: string | null; content: SheetContent;
    printedAt: string | null; printCount: number; createdAt: string; createdBy: { fullName: string };
    prints: { id: string; printedAt: string; isReprint: boolean; printedBy: { fullName: string } }[];
    document: { id: string; code: string; title: string; submissionCount: number; returnCount: number; status: { code: string; name: string; color: string } };
  };
  state: { canEdit: boolean; canEditOther: boolean; canPrint: boolean; canReprint: boolean; canResubmit: boolean; canUnprint: boolean; nextResubmitNo: number; bksReturned: boolean; signed: boolean; atBks: boolean };
  versions: { id: string; code: string; resubmitNo: number; status: string; printedAt: string | null; printCount: number }[];
  approval: { waitingFor: string | null; toBks: boolean; canConfirm: boolean; canReturn: boolean; stageTargets: string[] };
  stages: Record<string, { at: string; by: string } | null>;
};

/** "Phụ trách liên quan - Đã kiểm tra" -> người xác nhận + việc đã làm */
const stageHead = (done: string) => { const i = done.indexOf(" - "); return i < 0 ? { who: done, verb: "" } : { who: done.slice(0, i), verb: done.slice(i + 3) }; };

export default function FormDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const toast = useToast();
  const me = useMe();
  const { confirm, dialog } = useConfirm();
  const [askPrinted, setAskPrinted] = useState(false);
  const [resubmitOpen, setResubmitOpen] = useState(false);
  const [reason, setReason] = useState("");
  // Sửa ô Nội dung khác của phiếu đã in (null = đóng hộp)
  const [other, setOther] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Xác nhận giai đoạn / trả về / đổi trạng thái ngay trên trang phiếu
  const [act, setAct] = useState<{ action: string; doc: ActionDoc } | null>(null);
  // Đang mở hộp thoại thì không tự cập nhật, để phiếu không đổi giữa chừng
  const { data, error, mutate } = useApi<Data>(`/api/signing-forms/${id}`, act || askPrinted || resubmitOpen || other !== null ? undefined : AUTO_REFRESH);
  // Từ trang hồ sơ bấm Trình ký lại (?resubmit=1): mở sẵn hộp Trình ký lại một lần
  const autoResubmit = useRef(false);
  useEffect(() => {
    if (autoResubmit.current || !data?.state.canResubmit || !(data.state.bksReturned || data.state.signed)) return;
    if (new URLSearchParams(window.location.search).get("resubmit") !== "1") return;
    autoResubmit.current = true;
    setResubmitOpen(true);
  }, [data]);

  if (error && !(data && isTemporaryError(error))) return <ErrorBox error={error} />;
  if (!data) return <Spinner />;
  const { form, state, versions, approval, stages } = data;
  const cur = stageIndex(form.document.status.code);
  const openAct = (action: string) => setAct({ action, doc: { id: form.document.id, code: form.document.code, title: form.document.title, status: form.document.status } });
  const reprintOk = state.canReprint;
  const locked = form.status === "PRINTED" && !reprintOk;

  const doPrint = () => {
    window.print(); // trình duyệt chờ đến khi hộp thoại in đóng
    setAskPrinted(true);
  };

  const confirmPrinted = async () => {
    setBusy(true);
    try {
      const r = await api<{ reprint: boolean }>(`/api/signing-forms/${id}/print`, { method: "POST" });
      toast("success", r.reprint ? "Đã ghi nhận in lại" : "Đã lưu phiếu và ghi nhận trình ký vào hồ sơ");
      setAskPrinted(false);
      mutate();
    } catch (e) {
      toast("error", (e as Error).message);
      setAskPrinted(false);
      mutate();
    } finally {
      setBusy(false);
    }
  };

  const resubmit = async () => {
    setBusy(true);
    try {
      const r = await api<{ id: string; code: string }>(`/api/signing-forms/${id}/resubmit`, { method: "POST", json: { reason } });
      toast("success", `Đã tạo phiếu trình ký lại ${r.code}. Kiểm tra nội dung rồi in.`);
      setResubmitOpen(false);
      setReason("");
      router.push(`/forms/${r.id}`);
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveOther = async () => {
    setBusy(true);
    try {
      await api(`/api/signing-forms/${id}/other-content`, { method: "PATCH", json: { otherContent: other ?? "" } });
      toast("success", "Đã cập nhật Nội dung khác");
      setOther(null);
      mutate();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeDraft = async () => {
    if (!(await confirm("Xóa phiếu đang soạn", `Xóa phiếu ${form.code}? Phiếu chưa in nên không ảnh hưởng số liệu.`, { danger: true }))) return;
    try {
      await api(`/api/signing-forms/${id}`, { method: "DELETE" });
      toast("success", "Đã xóa phiếu");
      router.push("/forms");
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };

  // Người tạo phiếu hoàn về soạn phiếu để sửa nội dung (hồ sơ chưa tới Ban kiểm soát)
  const unprint = async () => {
    if (!(await confirm("Hoàn về soạn phiếu", `Hoàn phiếu ${form.code} về đang soạn để sửa nội dung? Lần nộp trình này được bỏ như chưa in (các xác nhận Phụ trách liên quan / Quản lý phòng ban của lần này cũng bỏ). Sửa xong bấm In phiếu để nộp lại.`))) return;
    try {
      await api(`/api/signing-forms/${id}/unprint`, { method: "POST" });
      toast("success", "Đã hoàn về soạn phiếu");
      mutate();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };

  // Quản trị viên xóa phiếu đã in (đang trình hoặc đã xong): xóa (ẩn) luôn hồ sơ của phiếu, khôi phục được
  const removePrinted = async () => {
    if (!(await confirm("Xóa phiếu và hồ sơ", `Xóa phiếu ${form.code} cùng hồ sơ ${form.document.code}? Hồ sơ được chuyển vào mục Hồ sơ đã xóa (Quản trị hệ thống → Sao lưu & dữ liệu mẫu), khôi phục được cho tới khi Quản trị viên xóa hẳn khỏi CSDL.`, { danger: true }))) return;
    try {
      await api(`/api/signing-forms/${id}`, { method: "DELETE" });
      toast("success", "Đã xóa phiếu và hồ sơ");
      router.push("/forms");
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };

  return (
    <>
      <div className="no-print">
        <button onClick={() => router.push("/forms")} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" /> Danh sách phiếu</button>
        <div className="card mb-4 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-brand-50 px-2 py-0.5 font-mono text-sm font-bold text-brand-700">{form.code}</span>
                {form.status === "DRAFT" ? <Badge tone="orange">Đang soạn - chưa in</Badge> : <Badge tone="green">Đã in · {form.printCount} lần</Badge>}
                <Badge tone={form.resubmitNo ? "red" : "blue"}>{form.resubmitNo ? `Trình lần ${form.resubmitNo + 1}` : "Trình lần đầu"}</Badge>
              </div>
              <h1 className="mt-2 text-lg font-bold text-slate-900">{form.content.docTitle}</h1>
              <p className="text-sm text-slate-500">
                Hồ sơ <Link className="font-medium text-brand-600 hover:underline" href={`/documents/${form.document.id}`}>{form.document.code}</Link> · <StatusBadge status={form.document.status} /> · Người lập phiếu: {form.createdBy.fullName}
                {form.printedAt && <> · In lần đầu: {fmtDateTime(form.printedAt)}</>}
              </p>
              {form.resubmitReason && <p className="mt-1 whitespace-pre-line text-sm"><b>Lý do trình lại:</b> {form.resubmitReason}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {state.canEdit && <Link href={`/forms/${id}/edit`}><Button variant="secondary" icon={<Pencil className="h-4 w-4" />}>Sửa</Button></Link>}
              {state.canEdit && <Button variant="ghost" className="text-red-600" icon={<Trash2 className="h-4 w-4" />} onClick={removeDraft}>Xóa nháp</Button>}
              {state.canPrint && <Button icon={<Printer className="h-4 w-4" />} onClick={doPrint}>In phiếu</Button>}
              {state.canEditOther && <Button variant="secondary" icon={<Pencil className="h-4 w-4" />} onClick={() => setOther(form.content.otherContent ?? "")}>Sửa Nội dung khác</Button>}
              {form.status === "PRINTED" && reprintOk && <Button variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={doPrint}>In lại</Button>}
              {state.canUnprint && <Button variant="secondary" icon={<Undo2 className="h-4 w-4" />} onClick={unprint}>Hoàn về soạn phiếu</Button>}
              {me.role === "ADMIN" && form.status === "PRINTED" && <Button variant="ghost" className="text-red-600" icon={<Trash2 className="h-4 w-4" />} onClick={removePrinted}>Xóa phiếu</Button>}
              {state.canResubmit && (state.bksReturned || state.signed) && <Button variant="warning" icon={<RotateCcw className="h-4 w-4" />} onClick={() => setResubmitOpen(true)}>Trình ký lại</Button>}
            </div>
          </div>
          {form.status === "DRAFT" && (
            <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Kiểm tra bản xem trước bên dưới rồi bấm <b>In phiếu</b>. Sau khi xác nhận đã in, nội dung phiếu được khóa, hồ sơ được ghi nhận {form.resubmitNo ? `trình lần ${form.resubmitNo + 1}` : "trình ký lần đầu"}, và bạn được in lại cho tới khi hồ sơ chuyển sang Ban kiểm soát.
            </p>
          )}
          {form.status === "PRINTED" && state.bksReturned && state.canResubmit && (
            <p className="mt-3 flex items-center gap-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              <RotateCcw className="h-4 w-4" /> Ban kiểm soát đã trả hồ sơ — bắt buộc bấm <b>Trình ký lại</b> (ghi lý do) để in ký lại. Hồ sơ sẽ quay về giai đoạn Trình Phụ trách liên quan.
            </p>
          )}
          {form.status === "PRINTED" && !reprintOk && !state.bksReturned && (
            <p className="mt-3 flex items-center gap-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              <Lock className="h-4 w-4" /> {state.atBks ? "Hồ sơ đã chuyển sang Ban kiểm soát" : state.canResubmit && state.signed ? "Lãnh đạo đã ký hồ sơ" : "Không phải phiếu mới nhất hoặc hồ sơ đã kết thúc"} — không được in lại. {state.canResubmit ? "Nếu cần trình lại (vd khách hàng điều chỉnh), bấm \"Trình ký lại\" và ghi rõ lý do." : ""}
            </p>
          )}
        </div>

        {/* Bước đang trình của hồ sơ (như Theo dõi trình ký) và xác nhận ngay tại đây */}
        {cur >= 0 && (
          <Card className="mb-4" title="Giai đoạn trình ký" subtitle={`Trình lần ${form.document.submissionCount} · thời điểm = lúc bấm xác nhận`}>
            <ol className="grid gap-2 md:grid-cols-5">
              {STAGES.map((s, i) => {
                const stamp = stages[s.code];
                const head = stageHead(s.done);
                const waiting = i === cur + 1 && !approval.toBks;
                return (
                  <li key={s.code} className={cx("rounded-lg border px-3 py-2", stamp ? "border-emerald-200 bg-emerald-50" : waiting ? "border-amber-300 bg-amber-50" : "border-slate-200")}>
                    <span className="block text-sm font-medium text-slate-800">{head.who}</span>
                    {stamp
                      ? <span className="mt-0.5 block text-xs text-slate-600"><CheckCircle2 className="mr-1 inline h-3.5 w-3.5 text-emerald-500" /><b className="font-medium text-emerald-700">{head.verb || "Xong"}</b> · {fmtDateTime(stamp.at)} · {stamp.by}</span>
                      : <span className={cx("mt-0.5 block text-xs", waiting ? "font-semibold text-amber-700" : "text-slate-400")}>{waiting ? "Đang chờ xác nhận" : "—"}</span>}
                  </li>
                );
              })}
            </ol>
            {(approval.waitingFor || approval.stageTargets.length > 0) && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
                {approval.waitingFor && <span>Đang chờ <b>{approval.waitingFor}</b> xác nhận.</span>}
                {approval.canConfirm && <Button onClick={() => openAct("advance")}>{approval.toBks ? TO_BKS.label : STAGE_CONFIRM_LABEL[form.document.status.code]}</Button>}
                {approval.canReturn && <Button variant="danger" icon={<Undo2 className="h-4 w-4" />} onClick={() => openAct("return")}>Trả về</Button>}
                {approval.stageTargets.length > 0 && <Button variant="secondary" onClick={() => openAct("change_stage")}>Đổi trạng thái</Button>}
              </div>
            )}
          </Card>
        )}
      </div>

      <div className="print-root card scroll-thin mb-4 overflow-x-auto bg-slate-100 p-4">
        <div className={cx("mx-auto w-fit bg-white p-[6mm] shadow", locked && "opacity-60")}>
          <SigningSheet c={form.content} resubmitNo={form.resubmitNo} reason={form.resubmitReason} code={form.code} locked={locked} />
        </div>
      </div>

      <div className="no-print grid gap-4 lg:grid-cols-2">
        <Card title="Lịch sử in" bodyClass="p-0">
          <table className="w-full">
            <thead><tr><th className="th">Thời điểm</th><th className="th">Người in</th><th className="th">Loại</th></tr></thead>
            <tbody>
              {!form.prints.length && <tr><td colSpan={3} className="td py-6 text-center text-slate-400">Chưa in</td></tr>}
              {form.prints.map((p) => (
                <tr key={p.id}><td className="td">{fmtDateTime(p.printedAt)}</td><td className="td">{p.printedBy.fullName}</td><td className="td">{p.isReprint ? <Badge>In lại</Badge> : <Badge tone="green">In lần đầu</Badge>}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Các lần trình của hồ sơ" bodyClass="p-0">
          <table className="w-full">
            <thead><tr><th className="th">Phiếu</th><th className="th">Lần</th><th className="th">Trạng thái</th><th className="th">In lúc</th></tr></thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.id} className={v.id === id ? "bg-blue-50/50" : ""}>
                  <td className="td"><Link className="font-medium text-brand-600 hover:underline" href={`/forms/${v.id}`}>{v.code}</Link></td>
                  <td className="td">{v.resubmitNo ? `Trình lần ${v.resubmitNo + 1}` : "Lần đầu"}</td>
                  <td className="td">{v.status === "DRAFT" ? <Badge tone="orange">Đang soạn</Badge> : <Badge tone="green">Đã in ({v.printCount})</Badge>}</td>
                  <td className="td">{fmtDateTime(v.printedAt) || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>

      <Modal
        open={askPrinted}
        onClose={() => setAskPrinted(false)}
        size="sm"
        title="Xác nhận đã in"
        footer={<><Button variant="secondary" onClick={() => setAskPrinted(false)}>Chưa in được</Button><Button loading={busy} onClick={confirmPrinted}>Đã in xong</Button></>}
      >
        <p className="text-sm text-slate-700">
          {form.status === "DRAFT"
            ? <>Phiếu đã được in ra giấy thành công? Khi xác nhận, nội dung phiếu sẽ được <b>khóa và lưu</b> làm dữ liệu thống kê, hồ sơ được ghi nhận <b>{form.resubmitNo ? `trình lần ${form.resubmitNo + 1}` : "trình ký lần đầu"}</b>.</>
            : <>Ghi nhận một lần <b>in lại</b> phiếu {form.code}?</>}
        </p>
      </Modal>

      <Modal
        open={resubmitOpen}
        onClose={() => setResubmitOpen(false)}
        title="Trình ký lại"
        footer={<><Button variant="secondary" onClick={() => setResubmitOpen(false)}>Hủy</Button><Button variant="warning" loading={busy} disabled={reason.trim().length < 5} onClick={resubmit}>Tạo phiếu trình lại</Button></>}
      >
        <div className="space-y-3">
          <Field label="Trình lần" hint="Hệ thống tự tính theo số lần hồ sơ đã trình (lần đầu là lần 1)">
            <div className="input bg-slate-50 font-semibold">Lần {state.nextResubmitNo + 1}</div>
          </Field>
          <Field label="Lý do trình ký lại" required hint="Tối thiểu 5 ký tự. Nội dung được in lên phiếu và lưu để thống kê.">
            <textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          </Field>
          <p className="text-xs text-slate-500">Hệ thống tạo phiếu mới sao chép nội dung phiếu hiện tại (ngày trình = hôm nay). Bạn có thể sửa trước khi in.</p>
          {state.signed && <p className="text-xs text-slate-500">Hồ sơ Lãnh đạo đã ký: khi in phiếu mới, hồ sơ được trình lại từ đầu qua các bước xác nhận. Không tính là lỗi hồ sơ.</p>}
        </div>
      </Modal>
      <Modal
        open={other !== null}
        onClose={() => setOther(null)}
        title="Sửa Nội dung khác"
        footer={<><Button variant="secondary" onClick={() => setOther(null)}>Hủy</Button><Button loading={busy} onClick={saveOther}>Lưu</Button></>}
      >
        <Field label="Nội dung khác" hint="Phiếu đã in chỉ được cập nhật ô này (vd nội dung quản lý phụ trách yêu cầu bổ sung). Các ô khác giữ nguyên.">
          <textarea className="input" rows={4} value={other ?? ""} onChange={(e) => setOther(e.target.value)} autoFocus />
        </Field>
      </Modal>
      {act && <ActionDialog action={act.action} doc={act.doc} targets={approval.stageTargets} toBks={approval.toBks} onClose={() => setAct(null)} onDone={() => mutate()} />}
      {dialog}
    </>
  );
}
