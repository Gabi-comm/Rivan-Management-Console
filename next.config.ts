import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image on the VMware VM.
  output: "standalone",
  // S3 keys and website folder paths can end in a slash.
  skipTrailingSlashRedirect: true,
  serverExternalPackages: ["svg-captcha", "nodemailer"],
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
