"use client";
// Quản trị viên xem xét tên Công trình / CĐT / NCC / thầu phụ nhập tay ngoài danh mục:
// tên được ghi nhận lần đầu khi gõ trên hồ sơ hoặc phiếu trình ký. Thêm mới vào danh mục (sửa lại tên, mã, phân loại cho phù hợp)
// hoặc gán vào mục có sẵn: hồ sơ mang tên đó chuyển sang mục danh mục, tên được đánh dấu đã xem xét.
import Link from "next/link";
import { useState } from "react";
import { Link2, Plus } from "lucide-react";
import { api, useApi, useLookups } from "@/lib/client";
import { fmtDateTime } from "@/lib/dates";
import { Button, Card, ErrorBox, Select, Spinner, useToast } from "@/components/ui";
import { CatalogEditor } from "@/components/CatalogManager";

type Kind = "project" | "contractor";
/** investor: Chủ đầu tư ghi trên phiếu trình ký (công trình), id khi khớp mục CĐT trong danh mục */
type Row = { id: string; kind: Kind; name: string; createdAt: string; investor: { name: string; id: string | null } | null; docs: { id: string; code: string; project: string | null }[] };

const SECTIONS: { kind: Kind; title: string; entity: string }[] = [
  { kind: "project", title: "Công trình / dự án", entity: "projects" },
  { kind: "contractor", title: "CĐT / NCC / thầu phụ", entity: "contractors" },
];

export function OffCatalogReview() {
  const toast = useToast();
  const { data, error, mutate, isLoading } = useApi<Row[]>("/api/admin/off-catalog");
  const { data: lk, mutate: mutLk } = useLookups();
  const [pick, setPick] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState<Row | null>(null);

  const link = async (r: Row, targetId: string) => {
    try {
      const res = await api<{ updated: number }>("/api/admin/off-catalog", { method: "POST", json: { id: r.id, targetId } });
      toast("success", res.updated ? `Đã gán ${res.updated} hồ sơ vào danh mục` : "Đã xem xét (tên chỉ có trên phiếu, hồ sơ không đổi)");
      mutate();
      mutLk();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  };

  if (isLoading && !data) return <Spinner />;
  return (
    <>
      <ErrorBox error={error} />
      {SECTIONS.map((s) => {
        const rows = data?.filter((r) => r.kind === s.kind) ?? [];
        const opts = !lk ? [] : s.kind === "project"
          ? lk.projects.map((p) => ({ value: p.id, label: `${p.code} - ${p.name}` }))
          : lk.contractors.map((c) => ({ value: c.id, label: `${c.code} - ${c.name}` }));
        return (
          <Card key={s.kind} className="mb-4" title={`${s.title} nhập tay`} subtitle="Tên được điền ngoài danh mục trên hồ sơ / phiếu trình ký, chờ xem xét. Thêm mới vào danh mục hoặc gán vào mục có sẵn: các hồ sơ mang tên này chuyển sang mục danh mục" bodyClass="p-0">
            <div className="scroll-thin overflow-x-auto">
              <table className="w-full min-w-[820px]">
                <thead><tr><th className="th">Tên nhập tay</th><th className="th">Hồ sơ</th><th className="th">Ghi nhận lúc</th><th className="th w-[420px]">Xử lý</th></tr></thead>
                <tbody>
                  {rows.map((r) => {
                    const key = r.id;
                    return (
                      <tr key={key} className="hover:bg-slate-50">
                        <td className="td font-medium">{r.name}</td>
                        <td className="td whitespace-normal text-xs">
                          {r.docs.map((d, i) => (
                            <span key={d.id}>{i > 0 && ", "}<Link className="text-brand-600 hover:underline" href={`/documents/${d.id}`}>{d.code}</Link>{s.kind === "contractor" && d.project ? <span className="text-slate-400"> ({d.project})</span> : null}</span>
                          ))}
                        </td>
                        <td className="td text-xs">{fmtDateTime(r.createdAt)}</td>
                        <td className="td">
                          <div className="flex flex-wrap items-center gap-2">
                            <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAdding(r)}>Thêm mới vào danh mục</Button>
                            <div className="min-w-48 flex-1"><Select value={pick[key] ?? ""} onChange={(e) => setPick({ ...pick, [key]: e.target.value })} placeholder="— Gán vào mục có sẵn —" options={opts} /></div>
                            <Button size="sm" variant="secondary" icon={<Link2 className="h-3.5 w-3.5" />} disabled={!pick[key]} onClick={() => link(r, pick[key])}>Gán</Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {data && !rows.length && <tr><td colSpan={4} className="td py-8 text-center text-slate-400">Không có tên nhập tay chờ xem xét</td></tr>}
                </tbody>
              </table>
            </div>
          </Card>
        );
      })}
      {adding && (
        <CatalogEditor
          entity={adding.kind === "project" ? "projects" : "contractors"}
          row={null}
          initial={{ name: adding.name, ...(adding.investor?.id ? { investorId: adding.investor.id } : {}) }}
          note={adding.investor && (adding.investor.id
            ? <>Chủ đầu tư lấy theo phiếu trình ký: <b>{adding.investor.name}</b>. Kiểm tra, điều chỉnh nếu cần.</>
            : <>Phiếu trình ký ghi CĐT / đối tác: <b>{adding.investor.name}</b> (không có trong danh mục Chủ đầu tư). Chọn Chủ đầu tư phù hợp, hoặc thêm vào tab CĐT / NCC / thầu phụ trước.</>)}
          onClose={() => setAdding(null)}
          onSaved={(saved) => saved?.id && link(adding, saved.id)}
        />
      )}
    </>
  );
}
