import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 本機 Vite 不會讀 `_redirects`。/showcase/ 要直接給靜態展示書，不要掉進登入頁。 */
function showcaseStatic() {
  return {
    name: 'showcase-static',
    configureServer(server: { middlewares: { use: (fn: (req: { url?: string }, res: unknown, next: () => void) => void) => void } }) {
      server.middlewares.use((req, _res, next) => {
        const path = req.url?.split('?')[0];
        if (path === '/showcase' || path === '/showcase/') req.url = '/showcase/index.html';
        else if (path === '/showcase/admin') req.url = '/showcase/admin.html';
        next();
      });
    },
  };
}

/** 每次建置都留下版本。部署程式用 /version.json 確認正式站真的換成這一版。 */
function buildVersion() {
  return {
    name: 'build-version',
    apply: 'build' as const,
    generateBundle(this: { emitFile: (file: { type: 'asset'; fileName: string; source: string }) => void }) {
      let commit = process.env.GITHUB_SHA || process.env.CF_PAGES_COMMIT_SHA || '';
      if (!commit) {
        try { commit = execSync('git rev-parse HEAD').toString().trim(); } catch { commit = 'unknown'; }
      }
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ commit, builtAt: new Date().toISOString() }) });
    },
  };
}

export default defineConfig({
  plugins: [showcaseStatic(), buildVersion(), react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: true,
      },
      '/mcp': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: true,
      },
    },
  },
});
