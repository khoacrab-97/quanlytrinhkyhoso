"use client";
// Danh mục quản lý: Công trình/dự án, Loại hồ sơ, CĐT/NCC/thầu phụ, Nhóm lỗi, Nguyên nhân trả hồ sơ.
// Mọi tài khoản đều xem được. Quản trị viên: toàn quyền. Người được ủy quyền: thêm mới các danh mục được giao; sửa/xóa mục do chính mình thêm.
// Tab Thành viên: chỉ xem (lấy từ Người dùng). Tab Tên ngoài danh mục: chỉ Quản trị viên (xem xét tên nhập tay trên hồ sơ).
// Phòng ban, Khối, Trạng thái, Trường mở rộng nằm ở Quản trị hệ thống.
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { useCan, useMe } from "@/components/AppShell";
import { CatalogTable } from "@/components/CatalogManager";
import { MembersCatalog } from "@/components/Members";
import { OffCatalogReview } from "@/components/OffCatalog";
import { DELEGABLE_CATALOGS } from "@/lib/constants";
import { PageHeader, Tabs } from "@/components/ui";

function CatalogsInner() {
  const sp = useSearchParams();
  const router = useRouter();
  const me = useMe();
  const isAdmin = useCan()("catalog.manage");
  const tabs = [...Object.entries(DELEGABLE_CATALOGS), ["members", "Thành viên"], ...(isAdmin ? [["offCatalog", "Tên ngoài danh mục"]] : [])];
  const entity = tabs.some(([k]) => k === sp.get("tab")) ? sp.get("tab")! : tabs[0][0];
  const canAdd = (k: string) => isAdmin || me.catalogGrants.includes(k);
  return (
    <div>
      <PageHeader title="Danh mục quản lý" subtitle={isAdmin ? "Dữ liệu dùng chung, liên kết với toàn bộ các module — tránh nhập lặp lại" : me.catalogGrants.length ? "Bạn được ủy quyền thêm mới một số danh mục (có nút Thêm mới), và sửa / xóa được các mục do chính bạn thêm (xem cột Được thêm bởi)." : "Dữ liệu dùng chung (chỉ xem). Cần thêm mới thì liên hệ Quản trị viên để được ủy quyền."} />
      <Tabs value={entity} onChange={(t) => router.replace(`/catalogs?tab=${t}`)} tabs={tabs.map(([value, label]) => ({ value, label }))} />
      {entity === "members" ? <MembersCatalog /> : entity === "offCatalog" ? <OffCatalogReview /> : <CatalogTable key={entity} entity={entity} canEdit={isAdmin} canAdd={canAdd(entity)} />}
    </div>
  );
}

export default function CatalogsPage() {
  return <Suspense><CatalogsInner /></Suspense>;
}
