import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["exceljs", "pdfmake"],
  // Node nạp 2 gói này (exceljs cần) qua "module-sync" -> require.mjs, nhưng bước đóng gói standalone bỏ sót tệp đó
  outputFileTracingIncludes: { "/api/**/*": ["./node_modules/{generator-function,async-function}/require.mjs"] },
  poweredByHeader: false,
  experimental: {
    serverActions: { bodySizeLimit: "30mb" },
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
