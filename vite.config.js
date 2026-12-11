import base44 from "@base44/vite-plugin"
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

function betterAuthDevPlugin() {
  return {
    name: "better-auth-dev",
    async configureServer(server) {
      // Google + Better Auth cookies are host-only. 127.0.0.1 and localhost
      // are different sites, which produces state_mismatch on the callback.
      server.middlewares.use((req, res, next) => {
        const host = req.headers.host || "";
        if (host.startsWith("127.0.0.1")) {
          const port = host.includes(":") ? host.split(":")[1] : "5173";
          res.statusCode = 302;
          res.setHeader("Location", `http://localhost:${port}${req.url || "/"}`);
          res.end();
          return;
        }
        next();
      });

      const { toNodeHandler } = await import("better-auth/node");
      const { auth } = await import("./server/auth.ts");
      const { handleNeonEntity } = await import("./server/neon-entities.ts");
      const { handleAdminUsers } = await import("./server/admin-users.ts");
      const { handleJobApplicationResume } = await import("./server/job-application-resume.ts");
      const { handleBlobUpload, handleImageIngest } = await import("./server/blob-http.ts");
      const { handlePortalAccess } = await import("./server/portal-access.ts");
      const { handleMainSiteApplicationWebhook } = await import("./server/main-site-application.ts");
      const handler = toNodeHandler(auth);
      server.middlewares.use(async (req, res, next) => {
        const url = req.originalUrl || req.url || "";
        if (url.startsWith("/api/auth")) {
          req.url = url;
          return handler(req, res);
        }
        const pathname = url.split("?")[0] || "";
        if (pathname === "/api/admin/users") {
          return handleAdminUsers(req, res);
        }
        if (pathname === "/api/admin/resume") {
          req.url = url;
          return handleJobApplicationResume(req, res);
        }
        if (pathname === "/api/blob/upload") {
          return handleBlobUpload(req, res);
        }
        if (pathname === "/api/images/ingest") {
          return handleImageIngest(req, res);
        }
        if (pathname === "/api/portal/access") {
          return handlePortalAccess(req, res);
        }
        if (pathname === "/api/webhooks/main-site-application") {
          return handleMainSiteApplicationWebhook(req, res);
        }
        if (pathname === "/api/webhooks/meta-lead") {
          const { handleMetaLeadWebhook } = await import("./server/meta-lead-application.ts");
          return handleMetaLeadWebhook(req, res);
        }

        const parsed = new URL(url, "http://localhost");
        const entityMatch = parsed.pathname.match(/^\/api\/apps\/[^/]+\/entities\/([^/]+)(?:\/(.*))?$/);
        if (entityMatch) {
          return handleNeonEntity(req, res, decodeURIComponent(entityMatch[1]), entityMatch[2] || "", parsed.searchParams);
        }

        const fnMatch = parsed.pathname.match(/^\/api\/apps\/[^/]+\/functions\/([^/]+)$/);
        if (fnMatch) {
          const functionName = decodeURIComponent(fnMatch[1]);
          try {
            // Re-import so newly registered LOCAL_FUNCTIONS are picked up without a full
            // process restart when the neon-functions module is invalidated.
            const neon = await import("./server/neon-functions.ts");
            const handled = await neon.handleNeonFunction(req, res, functionName);
            if (handled) return;
            console.warn("[vite] local function not handled, proxying:", functionName);
          } catch (error) {
            console.error("[vite] local function error", functionName, error);
            if (!res.headersSent) {
              res.statusCode = 500;
              res.setHeader("Content-Type", "application/json");
              res.end(JSON.stringify({
                error: error?.message || "Local function failed",
              }));
              return;
            }
          }
        }

        next();
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }

  return {
    logLevel: "info",
    server: {
      host: true,
      port: 5173,
      strictPort: true,
    },
    plugins: [
      betterAuthDevPlugin(),
      base44({
        // Support for legacy code that imports the base44 SDK with @/integrations, @/entities, etc.
        // can be removed if the code has been updated to use the new SDK imports from @base44/sdk
        legacySDKImports: process.env.BASE44_LEGACY_SDK_IMPORTS === "true",
        hmrNotifier: true,
        navigationNotifier: true,
        analyticsTracker: true,
        visualEditAgent: true,
      }),
      react(),
    ],
  };
});