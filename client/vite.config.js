import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function collectPublicUrls(dir, rootDir) {
  const urls = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      urls.push(...collectPublicUrls(full, rootDir));
    } else if (entry.name !== "sw.js" && entry.name !== "robots.txt") {
      const rel = `/${path.relative(rootDir, full).replace(/\\/g, "/")}`;
      urls.push(rel);
    }
  }
  return urls;
}

function pwaServiceWorkerPlugin() {
  return {
    name: "krikbuzz-pwa-sw",
    apply: "build",
    closeBundle() {
      const distDir = path.resolve(process.cwd(), "dist");
      const swPath = path.join(distDir, "sw.js");
      if (!fs.existsSync(swPath)) {
        return;
      }

      const precacheUrls = Array.from(
        new Set(["/", ...collectPublicUrls(distDir, distDir)])
      ).sort();

      const hash = crypto.createHash("sha256");
      for (const rel of precacheUrls) {
        const target = rel === "/" ? path.join(distDir, "index.html") : path.join(distDir, rel.slice(1));
        if (fs.existsSync(target)) {
          hash.update(rel);
          hash.update(fs.readFileSync(target));
        }
      }
      const buildVersion = hash.digest("hex").slice(0, 12);

      const template = fs.readFileSync(swPath, "utf8");
      const rendered = template
        .replace('"__KRIKBUZZ_BUILD_VERSION__"', JSON.stringify(buildVersion))
        .replace("__KRIKBUZZ_PRECACHE_URLS__", JSON.stringify(precacheUrls));

      fs.writeFileSync(swPath, rendered, "utf8");
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pwaServiceWorkerPlugin()],
});
