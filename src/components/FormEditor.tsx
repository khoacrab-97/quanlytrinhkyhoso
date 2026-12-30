"use client";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { mutate } from "swr";
import { Save } from "lucide-react";
import { api, typeFitsDept, useApi, useLookups } from "@/lib/client";
import { toInputDate } from "@/lib/dates";
import { STATUS } from "@/lib/constants";
import { SigningSheet, type SheetContent } from "./SigningSheet";
import { useMe } from "./AppShell";
import { Button, Card, ErrorBox, Field, Modal, Select, Spinner, useToast } from "./ui";

type DocLite = { id: string; code: string; title: string; submissionCount: number; status: { name: string; category: string } };
type Opt = { value: string; label: string; name: string };

const OPEN_CATS = ["DRAFT", "RETURNED", "REVISING", "SUBMITTED", "REVIEWING"];
const NOT_IN_CATALOG = "Lưu ý, thông tin không thuộc dữ liệu chung";

const norm = (s: string) => s.trim().toLowerCase();
/** Tìm mục danh mục khớp với nội dung nhập tay (theo tên hoặc "mã - tên") */
const match = (opts: Opt[], text: string) => opts.find((o) => norm(o.name) === norm(text) || norm(o.label) === norm(text));

/** Ô nhập tay có gợi ý theo danh mục; cảnh báo khi nội dung không có trong danh mục */
function SuggestInput({ value, onChange, options, placeholder }: { value: string; onChange: (v: string) => void; options: Opt[]; placeholder?: string }) {
  const id = useId();
  const off = !!value.trim() && !match(options, value);
  return (
    <>
      <input className="input" list={id} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      <datalist id={id}>{options.map((o) => <option key={o.value} value={o.name}>{o.label}</option>)}</datalist>
      {off && <span className="mt-1 block text-xs font-medium text-amber-600">{NOT_IN_CATALOG}</span>}
    </>
  );
}

/** Trường danh mục ở bước 1: chọn danh sách thả xuống, hoặc nhập tay rồi gợi ý theo danh mục */
function CatalogPick({ typed, id, text, options, placeholder, onPick }: { typed: boolean; id: string; text: string; options: Opt[]; placeholder: string; onPick: (id: string, text: string) => void }) {
  if (!typed) return <Select value={id} onChange={(e) => onPick(e.target.value, options.find((o) => o.value === e.target.value)?.name ?? "")} placeholder={placeholder} options={options} />;
  return <SuggestInput value={text} options={options} placeholder="Gõ để tìm trong danh mục" onChange={(v) => onPick(match(options, v)?.value ?? "", v)} />;
}

export function FormEditor({ id, initial, initialReason, resubmitNo: fixedNo, presetDocumentId, copyFromId }: {
  id?: string; initial?: SheetContent; initialReason?: string | null; resubmitNo?: number; presetDocumentId?: string;
  /** Sao chép hồ sơ: tạo hồ sơ + phiếu mới, nội dung giữ nguyên như hồ sơ gốc, chỉ mã mới */
  copyFromId?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const me = useMe();
  const { data: lk } = useLookups();
  const editing = !!id;
  const [mode, setMode] = useState<"existing" | "new">(presetDocumentId ? "existing" : "new");
  const [documentId, setDocumentId] = useState(presetDocumentId ?? "");
  const [nd, setNd] = useState({ typeId: "", projectId: "", departmentId: "", contractorId: "" });
  // Cách nhập ở bước 1: chọn danh sách / nhập tay có gợi ý (text = nội dung đang gõ)
  const [typed, setTyped] = useState(true);
  const [txt, setTxt] = useState({ project: "", partner: "" });
  // Người lập: tạo cho cá nhân / tạo giúp hộ người cùng phòng
  const [forOther, setForOther] = useState(false);
  const [preparerId, setPreparerId] = useState("");
  // Hồ sơ có sẵn: phòng ban và người lập của hồ sơ (để điền sẵn Phụ trách liên quan / Quản lý phòng ban)
  const [docRef, setDocRef] = useState<{ departmentId: string; preparerId: string } | null>(null);
  const [c, setC] = useState<SheetContent>(
    initial ?? {
      docTitle: "", projectName: "", partnerName: "", submitDate: toInputDate(new Date()), departmentName: me.departmentName ?? "",
      otherContent: "", preparerName: me.fullName, relatedPersonName: "", managerName: "",
    },
  );
  const [pickDate, setPickDate] = useState(() => !!initial && initial.submitDate !== toInputDate(new Date()));
  const [reason, setReason] = useState(initialReason ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Sao chép: giữ Phụ trách liên quan / Quản lý phòng ban như phiếu gốc cho tới khi đổi phòng ban hoặc người lập
  const keepNames = useRef(false);
  const preview = useRef<HTMLDivElement>(null);
  // Đã nhập/sửa nội dung mà chưa lưu -> rời trang thì hỏi Lưu / Không lưu / Ở lại
  const [dirty, setDirty] = useState(false);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);

  const { data: docs } = useApi<{ rows: DocLite[] }>(!editing ? "/api/documents?flag=open&pageSize=1000&sort=createdAt&dir=desc" : null);
  const openDocs = (docs?.rows ?? []).filter((d) => OPEN_CATS.includes(d.status.category));
  const selected = openDocs.find((d) => d.id === documentId);
  const resubmitNo = editing ? fixedNo ?? 0 : mode === "existing" ? selected?.submissionCount ?? 0 : 0;

  // Chọn hồ sơ có sẵn -> tự điền nội dung phiếu
  useEffect(() => {
    if (editing || mode !== "existing" || !documentId) return;
    api<{ doc: { title: string; priority: number; departmentId: string; preparerId: string; project: { name: string; investor: string | null } | null; projectText: string | null; contractorText: string | null; contractor: { name: string } | null; department: { name: string }; preparer: { fullName: string } } }>(`/api/documents/${documentId}`)
      .then(({ doc }) => {
        setDocRef({ departmentId: doc.departmentId, preparerId: doc.preparerId });
        setC((x) => ({
          ...x, docTitle: doc.title, projectName: doc.project?.name ?? doc.projectText ?? "", partnerName: doc.contractor?.name ?? doc.contractorText ?? doc.project?.investor ?? "",
          departmentName: doc.department.name, preparerName: doc.preparer.fullName, urgent: doc.priority === 1,
        }));
      })
      .catch((e) => toast("error", e.message));
  }, [documentId, mode, editing, toast]);

  // Sao chép (chỉ hồ sơ Lãnh đạo đã ký): điền bước 1 theo hồ sơ gốc, nội dung phiếu theo phiếu gần nhất của hồ sơ gốc (chưa có phiếu: theo hồ sơ), ngày trình ký hôm nay
  useEffect(() => {
    if (editing || !copyFromId) return;
    (async () => {
      const { doc } = await api<{ doc: {
        title: string; typeId: string; departmentId: string; projectId: string | null; projectText: string | null; contractorId: string | null; contractorText: string | null;
        project: { name: string } | null; contractor: { name: string } | null; department: { name: string }; preparer: { fullName: string }; signingForms: { id: string }[]; status: { code: string };
      } }>(`/api/documents/${copyFromId}`);
      if (doc.status.code !== STATUS.CEO_SIGNED) throw new Error("Chỉ sao chép hồ sơ Lãnh đạo đã ký");
      const formId = doc.signingForms[0]?.id;
      const content = formId ? (await api<{ form: { content: SheetContent } }>(`/api/signing-forms/${formId}`)).form.content : null;
      setMode("new");
      // Phòng ban: chỉ Quản trị viên lấy theo hồ sơ gốc (người khác theo phòng ban của mình)
      setNd((x) => ({ typeId: doc.typeId, projectId: doc.projectId ?? "", contractorId: doc.contractorId ?? "", departmentId: me.role === "ADMIN" || !x.departmentId ? doc.departmentId : x.departmentId }));
      setTxt({ project: doc.project?.name ?? doc.projectText ?? "", partner: doc.contractor?.name ?? doc.contractorText ?? "" });
      if (content) {
        keepNames.current = true;
        setC({ ...content, submitDate: toInputDate(new Date()) });
      } else {
        setC((x) => ({ ...x, docTitle: doc.title, projectName: doc.project?.name ?? doc.projectText ?? "", partnerName: doc.contractor?.name ?? doc.contractorText ?? "", departmentName: doc.department.name }));
      }
    })().catch((e) => toast("error", (e as Error).message));
  }, [copyFromId, editing, toast, me.role]);

  // Phòng ban trình ký mặc định = phòng ban của người lập (chỉ Quản trị viên được đổi)
  const myDeptId = lk?.users.find((u) => u.id === lk.me.id)?.departmentId ?? "";
  const canPickDept = me.role === "ADMIN" || !myDeptId;
  useEffect(() => {
    if (!myDeptId) return;
    setNd((x) => (x.departmentId ? x : { ...x, departmentId: myDeptId }));
  }, [myDeptId]);

  // Người lập và phòng ban đang áp dụng cho phiếu -> Phụ trách liên quan (cùng phòng, cùng khối) và Quản lý phòng ban
  const prepId = mode === "existing" ? docRef?.preparerId ?? "" : forOther && preparerId ? preparerId : me.id;
  const deptId = mode === "existing" ? docRef?.departmentId ?? "" : nd.departmentId;
  const prepDivision = lk?.users.find((u) => u.id === prepId)?.divisionId ?? null;
  const relatedOpts = (lk?.users ?? []).filter((u) => u.isRelatedPerson && u.id !== prepId && u.departmentId === deptId && (!prepDivision || u.divisionId === prepDivision));
  const managerOpts = (lk?.users ?? []).filter((u) => u.isDeptManager && u.departmentId === deptId);
  // Người lập là Phụ trách liên quan: ô Phụ trách liên quan khóa, không cần ký (chỉ ký ô Người lập)
  const prepIsRelated = !!lk?.users.find((u) => u.id === prepId)?.isRelatedPerson;
  const autoKey = `${deptId}|${prepId}|${relatedOpts.length}|${managerOpts.length}|${prepIsRelated}`;
  useEffect(() => {
    if (editing || !deptId || keepNames.current) return; // phiếu đang sửa / sao chép giữ nguyên nội dung
    setC((x) => ({ ...x, relatedPersonName: prepIsRelated ? "" : relatedOpts[0]?.fullName ?? "", noRelatedSign: prepIsRelated, managerName: managerOpts[0]?.fullName ?? "" }));
  }, [autoKey, editing]);

  // Màn hình hẹp: khung xem trước cuộn ngang tới dấu gấp ở góc phải phiếu
  useEffect(() => {
    const box = preview.current?.parentElement;
    if (box) box.scrollLeft = c.urgent ? box.scrollWidth : 0;
  }, [c.urgent, !lk]);

  useEffect(() => {
    if (!dirty) return;
    // Bấm vào liên kết trong app (menu, thông báo...) -> chặn lại để hỏi trước
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download") || a.origin !== location.origin) return;
      const to = a.pathname + a.search + a.hash;
      if (to === location.pathname + location.search + location.hash) return;
      e.preventDefault();
      e.stopPropagation();
      setLeaveTo(to);
    };
    // Tải lại / đóng tab -> trình duyệt tự hỏi
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    document.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onUnload);
    return () => { document.removeEventListener("click", onClick, true); window.removeEventListener("beforeunload", onUnload); };
  }, [dirty]);

  if (!lk) return <Spinner />;
  // Loại hồ sơ theo phòng ban trình ký (loại dùng chung và loại của phòng ban)
  const typeOpts: Opt[] = lk.types.filter((t) => t.id === nd.typeId || typeFitsDept(t, nd.departmentId)).map((t) => ({ value: t.id, label: t.name, name: t.name }));
  const projectOpts: Opt[] = lk.projects.map((p) => ({ value: p.id, label: `${p.code} - ${p.name}`, name: p.name }));
  const deptOpts: Opt[] = lk.departments.map((d) => ({ value: d.id, label: d.name, name: d.name }));
  const contractorOpts: Opt[] = lk.contractors.map((t) => ({ value: t.id, label: t.name, name: t.name }));
  const project = lk.projects.find((p) => p.id === nd.projectId);
  // Dự án có gắn đối tác thì chỉ chọn trong danh sách đối tác của dự án
  // Chủ đầu tư của dự án luôn có trong danh sách (không lặp nếu đã là đối tác)
  // Đã chọn dự án: Chủ đầu tư của dự án, các đối tác đã gắn với dự án, rồi mọi NCC / thầu phụ trong danh mục
  // (hồ sơ của công trình có thể liên quan tới NCC / thầu phụ chứ không phải Chủ đầu tư)
  const kindLabel = { INVESTOR: "Chủ đầu tư", SUPPLIER: "NCC", SUBCONTRACTOR: "Thầu phụ" } as const;
  const partnerOpts: Opt[] = project
    ? [...lk.contractors]
        .filter((t) => t.id === project.investorId || project.partnerIds.includes(t.id) || t.kind !== "INVESTOR")
        .sort((a, b) => Number(b.id === project.investorId) - Number(a.id === project.investorId) || Number(project.partnerIds.includes(b.id)) - Number(project.partnerIds.includes(a.id)))
        .map((t) => ({ value: t.id, label: `${t.name} (${kindLabel[t.kind]})`, name: t.name }))
    : contractorOpts;
  // Tạo hộ: người cùng phòng ban, không gồm Quản lý phòng ban (Quản trị viên chọn được mọi người, trừ Ban kiểm soát)
  const bksDeptId = lk.departments.find((d) => d.code === "BKS")?.id;
  const others = lk.users.filter((u) => u.id !== me.id && !u.isDeptManager && u.departmentId && u.departmentId !== bksDeptId && (me.role === "ADMIN" || u.departmentId === myDeptId));
  const set = (k: keyof SheetContent, v: string) => setC((x) => ({ ...x, [k]: v }));
  const pickPreparer = (uid: string) => {
    keepNames.current = false;
    setPreparerId(uid);
    const u = lk.users.find((x) => x.id === uid);
    setC((x) => ({ ...x, preparerName: u?.fullName ?? me.fullName }));
    if (u?.departmentId && me.role === "ADMIN") setNew("departmentId", u.departmentId);
  };
  const setNew = (k: keyof typeof nd, v: string) => {
    setNd((x) => ({ ...x, [k]: v }));
    if (k === "projectId" && !v) {
      // Bỏ dự án đang chọn trong danh mục (đổi sang tên nhập tay): xóa CĐT / NCC đã điền theo dự án cũ, cả ở nội dung phiếu.
      // Đang gõ tên ngoài danh mục (chưa chọn dự án nào): giữ nguyên CĐT / NCC người lập đã nhập
      if (nd.projectId) {
        setNd((x) => ({ ...x, contractorId: "" }));
        setTxt((x) => ({ ...x, partner: "" }));
        setC((x) => ({ ...x, partnerName: "" }));
      }
    } else if (k === "projectId") {
      const p = lk.projects.find((x) => x.id === v);
      // Chọn dự án -> tự điền tên dự án và Chủ đầu tư của dự án (dự án chưa gắn Chủ đầu tư mà chỉ có 1 đối tác thì điền đối tác đó).
      // Hồ sơ liên quan NCC / thầu phụ thì người lập sửa lại ô này.
      const only = p?.partnerIds.length === 1 ? lk.contractors.find((t) => t.id === p.partnerIds[0]) : undefined;
      const pick = lk.contractors.find((t) => t.id === p?.investorId) ?? only;
      setNd((x) => ({ ...x, projectId: v, contractorId: pick?.id ?? "" }));
      setTxt((x) => ({ ...x, partner: pick?.name ?? "" }));
      if (p) setC((x) => ({ ...x, projectName: p.name, partnerName: pick?.name ?? p.investor ?? "" }));
    }
    if (k === "departmentId") {
      keepNames.current = false;
      const d = lk.departments.find((x) => x.id === v);
      if (d) setC((x) => ({ ...x, departmentName: d.name }));
      // Đổi phòng ban: bỏ loại hồ sơ không thuộc phòng ban mới
      setNd((x) => (lk.types.some((t) => t.id === x.typeId && typeFitsDept(t, v)) ? x : { ...x, typeId: "" }));
    }
    if (k === "contractorId") {
      const t = lk.contractors.find((x) => x.id === v);
      if (t) setC((x) => ({ ...x, partnerName: t.name }));
    }
  };
  const today = toInputDate(new Date());

  /** dest: trang cần chuyển tới sau khi lưu (khi lưu từ hộp nhắc rời trang) */
  const save = async (dest?: string) => {
    setBusy(true);
    setErr(null);
    try {
      if (editing) {
        await api(`/api/signing-forms/${id}`, { method: "PATCH", json: { content: c, reason: resubmitNo > 0 ? reason : null } });
        await mutate(`/api/signing-forms/${id}`); // trang phiếu hiện đúng nội dung vừa lưu, không dùng lại bản đã tải lúc mở trang sửa
        toast("success", "Đã lưu phiếu");
        setDirty(false);
        router.push(dest ?? `/forms/${id}`);
      } else {
        if (mode === "new" && forOther && !preparerId) throw new Error("Chọn người được tạo hộ");
        const body = mode === "existing"
          ? { documentId, content: c, reason: resubmitNo > 0 ? reason : null }
          : { newDocument: { ...nd, projectId: nd.projectId || null, contractorId: nd.contractorId || null, preparerId: forOther ? preparerId : null }, content: c };
        if (mode === "existing" && !documentId) throw new Error("Chọn hồ sơ cần trình ký");
        const r = await api<{ id: string; code: string }>("/api/signing-forms", { method: "POST", json: body });
        toast("success", `Đã tạo phiếu ${r.code}. Kiểm tra lại bản xem trước rồi bấm In.`);
        setDirty(false);
        router.push(dest ?? `/forms/${r.id}`);
      }
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const nameField = (k: "relatedPersonName" | "managerName", opts: { id: string; fullName: string }[]) =>
    opts.length > 1
      ? <Select value={c[k]} onChange={(e) => set(k, e.target.value)} placeholder="— Bỏ trống để ký tay —" options={opts.map((u) => ({ value: u.fullName, label: u.fullName }))} />
      : <input className="input" value={c[k]} onChange={(e) => set(k, e.target.value)} placeholder="Bỏ trống để ký tay" />;

  const urgentField = (
    <Field label="Mức độ" hint="Tích để đóng dấu HỒ SƠ GẤP trên phiếu">
      <span className="input flex items-center gap-2"><input type="checkbox" checked={!!c.urgent} onChange={(e) => setC((x) => ({ ...x, urgent: e.target.checked }))} /> Hồ sơ gấp</span>
    </Field>
  );

  return (
    <div className="grid gap-4 2xl:grid-cols-2">
      <div className="space-y-4" onChange={() => setDirty(true)}>
        {!editing && (
          <Card title="1. Hồ sơ trình ký">
            <div className="mb-3 flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="radio" checked={mode === "new"} onChange={() => setMode("new")} /> Tạo hồ sơ mới</label>
              <label className="flex items-center gap-2"><input type="radio" checked={mode === "existing"} onChange={() => setMode("existing")} /> Hồ sơ đã có trên hệ thống</label>
            </div>
            {mode === "existing" ? (
              <>
                <Field label="Chọn hồ sơ" required hint={selected ? (selected.submissionCount ? `Hồ sơ đã trình ${selected.submissionCount} lần → phiếu này là TRÌNH LẦN ${selected.submissionCount + 1}` : "Hồ sơ chưa trình → phiếu trình lần đầu") : undefined}>
                  <Select value={documentId} onChange={(e) => setDocumentId(e.target.value)} placeholder="— Chọn hồ sơ —" options={openDocs.map((d) => ({ value: d.id, label: `${d.code} · ${d.title} (${d.status.name})` }))} />
                </Field>
                <div className="mt-3">{urgentField}</div>
              </>
            ) : (
              <>
                <div className="mb-3 rounded-lg border border-slate-200 p-3">
                  <div className="flex flex-wrap gap-4 text-sm">
                    <span className="font-semibold text-slate-600">Người lập:</span>
                    <label className="flex items-center gap-2"><input type="radio" checked={!forOther} onChange={() => { setForOther(false); pickPreparer(""); }} /> Tạo cho cá nhân</label>
                    <label className="flex items-center gap-2"><input type="radio" checked={forOther} onChange={() => setForOther(true)} /> Tạo giúp hộ người khác</label>
                  </div>
                  {forOther && (
                    <Field label="Người được tạo hộ (là người lập trên phiếu)" required className="mt-2" hint={me.role === "ADMIN" ? undefined : "Người cùng phòng ban"}>
                      <Select value={preparerId} onChange={(e) => pickPreparer(e.target.value)} placeholder="— Chọn người —" options={others.map((u) => ({ value: u.id, label: u.fullName }))} />
                    </Field>
                  )}
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <Field label="Loại hồ sơ" required>
                    <Select value={nd.typeId} onChange={(e) => setNew("typeId", e.target.value)} placeholder="— Chọn —" options={typeOpts} />
                  </Field>
                  <div>
                    <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3 text-xs font-semibold text-slate-600">
                      <span>Dự án / Công trình<span className="text-red-500"> *</span></span>
                      <span className="flex gap-3 font-normal" title="Áp dụng cho Dự án và Chủ đầu tư / NCC / Thầu phụ">
                        <label className="flex items-center gap-1"><input type="radio" checked={!typed} onChange={() => setTyped(false)} /> Theo danh sách</label>
                        <label className="flex items-center gap-1"><input type="radio" checked={typed} onChange={() => setTyped(true)} /> Nhập tay</label>
                      </span>
                    </div>
                    <CatalogPick typed={typed} id={nd.projectId} text={txt.project} options={projectOpts} placeholder="— Chọn —" onPick={(v, t) => { setNew("projectId", v); setTxt((x) => ({ ...x, project: t })); if (!v) set("projectName", t); }} />
                    {typed && <span className="mt-1 block text-xs text-slate-400">{nd.projectId ? "Có trong danh mục" : "Ngoài danh mục: vẫn lưu được, báo cáo dùng đúng tên đã nhập. Tên mới được báo Quản trị viên xem xét thêm vào Danh mục"}</span>}
                  </div>
                  <Field label="Phòng ban trình ký" required hint={canPickDept ? undefined : "Theo phòng ban của người lập"}><Select disabled={!canPickDept} value={nd.departmentId} onChange={(e) => setNew("departmentId", e.target.value)} placeholder="— Chọn —" options={lk.departments.map((d) => ({ value: d.id, label: d.name }))} /></Field>
                  <Field label="Chủ đầu tư / NCC / Thầu phụ" hint={project ? "Mặc định là Chủ đầu tư của dự án. Hồ sơ liên quan NCC / thầu phụ: xóa và gõ để chọn, hoặc nhập tên ngoài danh mục" : "Chọn dự án trước"}>
                    <CatalogPick typed={typed} id={nd.contractorId} text={txt.partner} options={partnerOpts} placeholder="— Không chọn —" onPick={(v, t) => { setNew("contractorId", v); setTxt((x) => ({ ...x, partner: t })); if (!v) set("partnerName", t); }} />
                  </Field>
                  {urgentField}
                </div>
              </>
            )}
          </Card>
        )}

        <Card title={`${editing ? "" : "2. "}Nội dung phiếu (in đúng theo mẫu)`}>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Tên hồ sơ / Loại hồ sơ" required className="md:col-span-2"><textarea className="input" rows={2} value={c.docTitle} onChange={(e) => set("docTitle", e.target.value)} /></Field>
            <Field label="Dự án / Công trình" required><SuggestInput value={c.projectName} options={projectOpts} onChange={(v) => set("projectName", v)} /></Field>
            <Field label="Tên Chủ đầu tư / Nhà cung cấp / Thầu phụ…"><SuggestInput value={c.partnerName} options={contractorOpts} onChange={(v) => set("partnerName", v)} /></Field>
            <Field label="Ngày trình ký" required>
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <label className="flex items-center gap-1.5"><input type="radio" checked={!pickDate} onChange={() => { setPickDate(false); set("submitDate", today); }} /> Hôm nay</label>
                <label className="flex items-center gap-1.5"><input type="radio" checked={pickDate} onChange={() => setPickDate(true)} /> Chọn theo lịch</label>
                {pickDate && <input type="date" className="input w-auto" value={c.submitDate} onChange={(e) => set("submitDate", e.target.value)} />}
              </div>
            </Field>
            <Field label="Phòng ban"><SuggestInput value={c.departmentName} options={deptOpts} onChange={(v) => set("departmentName", v)} /></Field>
            <Field label="Trình ký lần" hint="Hệ thống tự xác định theo số lần hồ sơ đã trình">
              <div className="input bg-slate-50 font-semibold">{resubmitNo === 0 ? "☑ Lần đầu" : `☑ Trình lần: ${resubmitNo + 1}`}</div>
            </Field>
            {editing && urgentField}
            {resubmitNo > 0 && (
              <Field label="Lý do trình ký lại" required className="md:col-span-2"><textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            )}
            <Field label="Nội dung khác" className="md:col-span-2"><textarea className="input" rows={2} value={c.otherContent} onChange={(e) => set("otherContent", e.target.value)} /></Field>
            <Field label="Người lập"><input className="input" value={c.preparerName} onChange={(e) => set("preparerName", e.target.value)} /></Field>
            {(() => {
              // Người lập là Phụ trách liên quan: ô khóa, để trống
              const locked = (prepIsRelated && !editing) || !!c.noRelatedSign;
              return <Field label="Phụ trách liên quan" hint={!locked && !editing && deptId ? (relatedOpts.length ? "Theo phòng ban, khối của người lập" : "Phòng ban / khối chưa có Phụ trách liên quan") : undefined}>{locked ? <input className="input" value="" disabled /> : nameField("relatedPersonName", relatedOpts)}</Field>;
            })()}
            <Field label="Quản lý phòng ban" hint={!editing && deptId && !managerOpts.length ? "Phòng ban chưa có Quản lý phòng ban" : undefined}>{nameField("managerName", managerOpts)}</Field>
          </div>
        </Card>
        <ErrorBox error={err} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => router.back()}>Hủy</Button>
          <Button loading={busy} icon={<Save className="h-4 w-4" />} onClick={() => save()}>{editing ? "Lưu phiếu" : "Lưu & xem trước để in"}</Button>
        </div>
        <Modal
          open={!!leaveTo}
          size="sm"
          title="Phiếu trình ký chưa được lưu"
          onClose={() => setLeaveTo(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setLeaveTo(null)}>Ở lại</Button>
              <Button variant="danger" onClick={() => { const to = leaveTo!; setDirty(false); setLeaveTo(null); router.push(to); }}>Hủy, không lưu</Button>
              <Button icon={<Save className="h-4 w-4" />} onClick={() => { const to = leaveTo!; setLeaveTo(null); save(to); }}>Lưu</Button>
            </>
          }
        >
          <div className="text-sm text-slate-700">Bạn đang {editing ? "sửa" : "tạo"} phiếu trình ký. Muốn lưu lại trước khi chuyển trang, hay hủy các nội dung đã nhập?</div>
        </Modal>
      </div>

      <Card title="Xem trước bản in" subtitle="Khổ A5 ngang · Times New Roman 10pt · đúng bố cục mẫu công ty" bodyClass="scroll-thin overflow-x-auto bg-slate-100">
        <div ref={preview} className="inline-block bg-white p-[6mm] shadow">
          <SigningSheet c={c} resubmitNo={resubmitNo} reason={reason} />
        </div>
      </Card>
    </div>
  );
}
