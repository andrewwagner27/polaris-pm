import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

const date = process.env.MODUS_APPROVED_POLICY_DATE || '2026-12-17'
if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toISOString().slice(0,10)!==date)) {
  throw Error('Use an approved effective date in ISO format')
}
const asset = name => readFileSync(new URL('./docs/sms-review/' + name, import.meta.url))
const policies = date ? {date, privacy:asset('privacy.html').toString(), terms:asset('terms.html').toString()} : null

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), policies && {
    name:'approved-consent-evidence',
    generateBundle() {
      for (const name of ['consent.html','owner.png','settings.png','signup.png']) {
        this.emitFile({type:'asset',fileName:'sms-consent/'+name,source:asset(name)})
      }
    },
  }],
  define: {
    'import.meta.env.MODUS_REVIEWED_POLICIES': JSON.stringify(policies),
    'import.meta.env.VITE_DEPLOYMENT_ENV': JSON.stringify(process.env.VERCEL_ENV || 'development'),
  },
})
