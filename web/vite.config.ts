import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // For UI work: "npm run dev" here, while the platform runs in Docker.
  server: { proxy: { '/api': 'http://localhost:8021', '/ops': 'http://localhost:8021' } },
});
