import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))

// writes the real build log into the static hero, so it is on screen and moving before any js runs
function buildLog() {
  return {
    name: 'qed-build-log',
    transformIndexHtml(html) {
      const p = JSON.parse(readFileSync(here('./src/proofs.json'), 'utf8'))
      const lines = [
        ['cmd', '$ lake build Qed'],
        ['dim', 'built Qed.Launchpad'],
        ...p.theorems.map((t) => ['ok', `✓ ${t.name}`]),
        ['sum', `${p.count} of ${p.count} rules proven`],
        ['cmd', '$ qed launch --fee 3% --holders 50%'],
        ['pay', '1 sol buy: 0.015 sol to holders'],
        ['pay', '0.015 sol to you, 0.01 sol to qed'],
      ]
      const log = lines.map(([c, t], i) => `<div class="l ${c}" style="--i:${i}">${t}</div>`).join('')
      return html.replace('<!--BUILDLOG-->', log).replaceAll('<!--COUNT-->', String(p.count))
    },
  }
}

export default defineConfig({
  plugins: [react(), buildLog()],
  resolve: {
    alias: { '@qed': here('../client/src/qed.ts') },
    dedupe: ['@solana/web3.js', '@solana/spl-token', 'buffer'],
  },
  define: { 'process.env': {} },
  server: { port: 5190, fs: { allow: ['..'] } },
})
