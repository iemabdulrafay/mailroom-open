import type { NextConfig } from "next";

// MAILROOM_STANDALONE=1 builds the self-contained server used by the Windows desktop app
// into its own folder, so it never clashes with a running `next dev`.
const desktop = process.env.MAILROOM_STANDALONE === "1";

const nextConfig: NextConfig = {
  ...(desktop ? { output: "standalone" as const, distDir: "next-desktop" } : {}),
  serverExternalPackages: ["imapflow", "nodemailer"],
  experimental: {
    serverActions: { bodySizeLimit: "25mb" },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
