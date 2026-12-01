"use client";
// Logo 3D (three.js) ở trang Đăng nhập: dựng nổi đúng hình logo phẳng (src/app/icon.svg), xoay nhẹ qua lại.
import { useEffect, useRef } from "react";
import * as THREE from "three";

// Tọa độ trong logo SVG (khung 64x64, trục y hướng xuống) -> tọa độ 3D (tâm 0, trục y hướng lên)
const S = 16;
const X = (x: number) => (x - 32) / S;
const Y = (y: number) => (32 - y) / S;

/** Hình chữ nhật bo góc theo tọa độ SVG */
function roundRect(x: number, y: number, w: number, h: number, r: number) {
  const [l, rt, t, b, rad] = [X(x), X(x + w), Y(y), Y(y + h), r / S];
  const s = new THREE.Shape();
  s.moveTo(l + rad, b);
  s.lineTo(rt - rad, b);
  s.quadraticCurveTo(rt, b, rt, b + rad);
  s.lineTo(rt, t - rad);
  s.quadraticCurveTo(rt, t, rt - rad, t);
  s.lineTo(l + rad, t);
  s.quadraticCurveTo(l, t, l, t - rad);
  s.lineTo(l, b + rad);
  s.quadraticCurveTo(l, b, l + rad, b);
  return s;
}

/** Tờ hồ sơ có góc gấp (path chính của logo) */
function docShape() {
  const s = new THREE.Shape();
  s.moveTo(X(18), Y(13));
  s.lineTo(X(34), Y(13));
  s.lineTo(X(42), Y(21));
  s.lineTo(X(42), Y(48));
  s.quadraticCurveTo(X(42), Y(52), X(38), Y(52));
  s.lineTo(X(18), Y(52));
  s.quadraticCurveTo(X(14), Y(52), X(14), Y(48));
  s.lineTo(X(14), Y(17));
  s.quadraticCurveTo(X(14), Y(13), X(18), Y(13));
  return s;
}

function buildLogo() {
  const g = new THREE.Group();
  const mat = (color: string, roughness = 0.45) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.08 });
  const slab = (shape: THREE.Shape, depth: number, z: number, m: THREE.Material, bevel = 0) => {
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4, curveSegments: 16,
    });
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.z = z;
    g.add(mesh);
  };

  slab(roundRect(0, 0, 64, 64, 14), 0.35, -0.2, mat("#f59e0b", 0.35), 0.06); // nền
  slab(roundRect(22, 8, 26, 36, 4), 0.05, 0.21, mat("#fde7b8")); // tờ phía sau
  slab(docShape(), 0.06, 0.27, mat("#ffffff", 0.3)); // tờ hồ sơ
  const fold = new THREE.Shape([new THREE.Vector2(X(34), Y(13)), new THREE.Vector2(X(34), Y(21)), new THREE.Vector2(X(42), Y(21))]);
  slab(fold, 0.015, 0.33, mat("#adc9e9")); // góc gấp
  const navy = mat("#1e3a5f");
  for (const [x1, x2, y] of [[20, 31, 27], [20, 36, 33], [20, 29, 39]]) slab(roundRect(x1 - 1.5, y - 1.5, x2 - x1 + 3, 3, 1.5), 0.025, 0.33, navy); // các dòng chữ

  // Dấu tick đã ký duyệt: đĩa xanh navy, viền cam, tick trắng
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(12 / S, 12 / S, 0.16, 64), navy);
  disc.rotation.x = Math.PI / 2;
  disc.position.set(X(44), Y(44), 0.42);
  g.add(disc);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(12 / S, 1.5 / S, 16, 64), mat("#f59e0b", 0.35));
  ring.position.set(X(44), Y(44), 0.42);
  g.add(ring);
  const pts = [[38.5, 44.5], [42.5, 48.5], [50, 40.5]].map(([x, y]) => new THREE.Vector3(X(x), Y(y), 0.52));
  const path = new THREE.CurvePath<THREE.Vector3>();
  path.add(new THREE.LineCurve3(pts[0], pts[1]));
  path.add(new THREE.LineCurve3(pts[1], pts[2]));
  const white = mat("#ffffff", 0.3);
  g.add(new THREE.Mesh(new THREE.TubeGeometry(path, 32, 1.75 / S, 12), white));
  for (const p of pts) {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(1.75 / S, 16, 12), white);
    cap.position.copy(p);
    g.add(cap);
  }
  return g;
}

export default function Logo3D({ className }: { className?: string }) {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = box.current;
    // Khung bị ẩn (màn hình nhỏ: cột trái trang Đăng nhập không hiện) thì không dựng 3D
    if (!el || !el.offsetParent) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    camera.position.set(0, 0, 9);
    scene.add(new THREE.AmbientLight(0xffffff, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(3, 4, 6);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x8fb4e0, 1.5);
    rim.position.set(-5, -2, -3);
    scene.add(rim);
    const logo = buildLogo();
    scene.add(logo);

    const resize = () => {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    const t0 = performance.now();
    const frame = () => {
      const t = (performance.now() - t0) / 1000;
      logo.rotation.y = still ? -0.35 : Math.sin(t * 0.7) * 0.55;
      logo.rotation.x = still ? 0.12 : 0.1 + Math.sin(t * 0.45) * 0.1;
      logo.position.y = still ? 0 : Math.sin(t * 1.1) * 0.08;
      renderer.render(scene, camera);
      if (!still) raf = requestAnimationFrame(frame);
    };
    frame();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={box} className={className} aria-hidden="true" />;
}
