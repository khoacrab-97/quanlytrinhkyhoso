"use client";
// Danh sách thành viên: sắp xếp theo vai trò rồi theo tên, lọc theo phòng ban (Tất cả + từng phòng)
import { useState } from "react";
import { useLookups } from "@/lib/client";
import { Badge, Card, Spinner } from "./ui";

type Member = { fullName: string; role: string; isDeptManager: boolean; isRelatedPerson: boolean };

/** bks: người dùng thuộc phòng ban Ban kiểm soát (mã BKS) - vai trò Ban kiểm soát */
export function MemberRoleBadge({ u, bks }: { u: Member; bks?: boolean }) {
  if (u.role === "ADMIN") return <Badge tone="red">Quản trị viên</Badge>;
  if (bks) return <Badge tone="orange">Ban kiểm soát</Badge>;
  if (u.isDeptManager) return <Badge tone="violet">Quản lý phòng ban</Badge>;
  if (u.isRelatedPerson) return <Badge tone="blue">Phụ trách liên quan</Badge>;
  return <span className="text-sm">Nhân viên</span>;
}

const rank = (u: Member) => (u.isDeptManager ? 0 : u.isRelatedPerson ? 1 : 2);
/** Tên = từ cuối của Họ tên (vd "Nguyễn Chí Khoa" -> "Khoa") */
const givenName = (n: string) => n.trim().split(/\s+/).pop() ?? "";

/** Quản lý phòng ban → Phụ trách liên quan → Nhân viên, sau đó theo tên (từ cuối của Họ tên) */
export const compareMembers = (a: Member, b: Member) =>
  rank(a) - rank(b) || givenName(a.fullName).localeCompare(givenName(b.fullName), "vi") || a.fullName.localeCompare(b.fullName, "vi");

/** Tab lọc theo phòng ban: Tất cả + các phòng ban có thành viên */
export function DeptTabs({ value, onChange, depts }: { value: string; onChange: (v: string) => void; depts: { id: string; name: string }[] }) {
  return (
    <div className="flex flex-wrap gap-1 border-b border-slate-200 px-4 py-2">
      {[{ id: "", name: "Tất cả" }, ...depts].map((d) => (
        <button key={d.id} className={`rounded-md px-3 py-1 text-sm ${value === d.id ? "bg-brand-600 text-white" : "text-slate-600 hover:bg-slate-100"}`} onClick={() => onChange(d.id)}>{d.name}</button>
      ))}
    </div>
  );
}

/** Phòng ban có ít nhất một thành viên, xếp theo tên */
export function deptsWithMembers(users: { departmentId?: string | null }[], departments: { id: string; name: string }[]) {
  const ids = new Set(users.map((u) => u.departmentId).filter(Boolean));
  return departments.filter((d) => ids.has(d.id)).sort((a, b) => a.name.localeCompare(b.name, "vi"));
}

/**
 * Tab Thành viên ở Danh mục quản lý: chỉ xem Họ tên, Phòng ban, Vai trò (lấy từ Người dùng).
 * Không gồm phòng ban Admin (tài khoản quản trị hệ thống). Tab Tất cả xếp theo Phòng → Vai trò → Tên.
 */
export function MembersCatalog() {
  const { data: lk } = useLookups();
  const [dept, setDept] = useState("");
  if (!lk) return <Spinner />;
  const depts = lk.departments.filter((d) => d.code !== "ADMIN");
  const deptById = new Map(depts.map((d) => [d.id, d]));
  const deptName = (u: { departmentId: string | null }) => (u.departmentId ? deptById.get(u.departmentId)?.name ?? "" : "");
  const members = lk.users.filter((u) => !u.departmentId || deptById.has(u.departmentId));
  const rows = members
    .filter((u) => !dept || u.departmentId === dept)
    .sort((a, b) => (dept ? 0 : (deptName(a) || "~").localeCompare(deptName(b) || "~", "vi")) || compareMembers(a, b));
  return (
    <Card title="Thành viên" subtitle="Danh sách người dùng đang hoạt động (chỉ xem). Thêm / sửa người dùng tại Quản trị hệ thống." bodyClass="p-0">
      <DeptTabs value={dept} onChange={setDept} depts={deptsWithMembers(members, depts)} />
      <div className="scroll-thin overflow-x-auto">
        <table className="w-full min-w-[560px]">
          <thead><tr><th className="th">Họ tên</th><th className="th">Phòng ban</th><th className="th">Vai trò</th></tr></thead>
          <tbody>
            {!rows.length && <tr><td colSpan={3} className="td py-6 text-center text-slate-400">Không có thành viên</td></tr>}
            {rows.map((u) => (
              <tr key={u.id} className="hover:bg-slate-50">
                <td className="td font-medium">{u.fullName}</td>
                <td className="td">{deptName(u) || "—"}</td>
                <td className="td"><MemberRoleBadge u={u} bks={u.departmentId ? deptById.get(u.departmentId)?.code === "BKS" : false} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
