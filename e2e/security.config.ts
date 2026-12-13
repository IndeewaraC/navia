import { defineConfig } from '@playwright/test';
import path from 'node:path';

export default defineConfig({
  testDir: './security',
  workers: 1,
  timeout: 30_000,
  reporter: 'list',
  outputDir: '../.next/security-results',
  use: { baseURL: 'http://127.0.0.1:3107', browserName: 'chromium', headless: true },
  webServer: {
    cwd: path.resolve(__dirname, '..'),
    command: 'node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3107',
    url: 'http://127.0.0.1:3107',
    reuseExistingServer: false,
    env: {
      NEXT_PUBLIC_SUPABASE_URL: 'https://security-fixture.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'security-fixture-anon-key',
      SUPABASE_SERVICE_ROLE_KEY: '',
      CRON_SECRET: '',
    },
  },
});
