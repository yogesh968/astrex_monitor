import type { NextConfig } from "next";

// The whole app is a live dashboard, so every page renders at request time.
// Cache Components (the scaffold default) is left off for that reason.
const nextConfig: NextConfig = {
  serverExternalPackages: [
    "@electric-sql/pglite",
    "@sparticuz/chromium",
    "puppeteer-core",
    "postgres",
  ],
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
