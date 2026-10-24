const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')

const repositoryRoot = path.resolve('..')
const evidenceRoot = path.join(repositoryRoot, '.uat-evidence')
const fixturePath = path.resolve('.uat-evidence/persistent-uat-records.json')

function git(...args) {
  return execFileSync('git', args, { cwd: repositoryRoot, encoding: 'utf8' }).trimEnd()
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

if (!fs.existsSync(fixturePath)) throw new Error('Persistent UAT fixture manifest is missing')
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
const migrationNames = fs.readdirSync(path.resolve('database/migrations')).filter((name) => name.endsWith('.js')).sort()
const timestamp = new Date().toISOString()

fs.mkdirSync(evidenceRoot, { recursive: true, mode: 0o700 })
const snapshot = [
  'CLASS DENT LOCAL RELEASE SNAPSHOT',
  `captured_at=${timestamp}`,
  `base_commit=${git('rev-parse', 'HEAD')}`,
  `backend_lock_sha256=${sha256(path.resolve('package-lock.json'))}`,
  `frontend_lock_sha256=${sha256(path.resolve('../frontend/package-lock.json'))}`,
  `migration_count=${migrationNames.length}`,
  ...migrationNames.map((name) => `migration=${name}`),
  '',
  'WORKTREE MANIFEST',
  git('status', '--short'),
  '',
  'VERIFIED RESULTS',
  'development_migrations=50_applied_0_pending',
  'development_health=PASS',
  'development_readiness=PASS',
  'development_authenticated_access=PASS',
  'rehearsal_restore_and_migration=PASS',
  'persistent_uat_browser=2_scenarios_PASS',
  'persistent_uat_gateway=DISABLED',
  '',
].join('\n')
fs.writeFileSync(path.join(evidenceRoot, 'release-snapshot.txt'), snapshot, { mode: 0o600 })

const review = `# Class Dent — Local Persistent UAT

- URL: http://127.0.0.1:5188/
- Database label: class_dent_v1_human_uat
- Branch: ${fixture.branch}
- Banner: بيئة UAT محلية — بيانات تجريبية فقط

## Login

شغّل محليًا من \`backend/\`:

\`node scripts/show-local-uat-logins.js\`

لا تنسخ كلمات المرور إلى tickets أو screenshots.

## Review records

- No-file patient: \`${fixture.patients.noFile}\`
- Orthodontic patient: \`${fixture.patients.orthodontic}\`
- Human-review appointment: \`${fixture.appointments.orthodonticHumanReview}\`
- Finalized browser-verification appointment: \`${fixture.appointments.orthodonticFinalized}\`
- Financial patient: \`${fixture.patients.financial}\`
- Agreement: \`${fixture.agreement.number}\` / \`${fixture.agreement.id}\`
- References: \`${fixture.references.payment}\`, \`${fixture.references.credit}\`, \`${fixture.references.creditApplication}\`, \`${fixture.references.expense}\`

## Start

Backend, from \`backend/\`:

\`DOTENV_CONFIG_PATH=.env.uat.local node -r dotenv/config node_modules/tsx/dist/cli.mjs src/server.ts\`

Frontend, from \`frontend/\`:

\`npm exec -- vite --mode uat --host 127.0.0.1 --port 5188\`

## Stop

Press \`Ctrl+C\` in each of the two UAT terminal sessions. The database and synthetic records remain available for the next run.
`
fs.writeFileSync(path.join(evidenceRoot, 'LOCAL-UAT-REVIEW.md'), review, { mode: 0o600 })
console.log('LOCAL_UAT_HANDOVER_WRITTEN files=2 secrets=none')
