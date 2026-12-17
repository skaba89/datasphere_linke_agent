import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const project = 'linkeqa' + randomBytes(10).toString('hex')
const env = {
  ...process.env,
  COMPOSE_DISABLE_ENV_FILE: '1',
  QA_DB_PASSWORD: randomBytes(32).toString('hex'),
  QA_SESSION: randomBytes(48).toString('hex'),
}
delete env.COMPOSE_ENV_FILES
delete env.COMPOSE_FILE

function execute(program, args, label) {
  const result = spawnSync(program, args, {
    cwd, env, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    timeout: 25 * 60 * 1000
  })
  // Neither Compose interpolation nor Prisma diagnostics belong in the report.
  if (result.status !== 0) throw new Error(label)
  return result.stdout.trim()
}

function compose(label, ...args) {
  console.log('• ' + label)
  return execute('docker', ['compose', '-p', project, '-f', 'compose.recette.yaml', ...args], label)
}

function checkLocalEngine() {
  const endpoint = env.DOCKER_HOST || execute('docker',
    ['context','inspect','--format','{{.Endpoints.docker.Host}}'], 'Lecture du contexte Docker')
  if (!/^(unix|npipe):\/\//.test(endpoint) || (env.DOCKER_CONTEXT && env.DOCKER_HOST)) {
    throw new Error('Choisir un contexte Docker local non ambigu')
  }
  execute('docker',['version','--format','{{.Server.Version}}'],'Accès au moteur Docker local')
}

let created = false
try {
  const sha = execute('git',['rev-parse','HEAD'],'Lecture du commit')
  const dirty = execute('git',['status','--porcelain'],'État du dépôt')
  console.log('Code ' + sha + (dirty ? ' (modifications locales présentes)' : ''))
  compose('Vérification de la configuration', 'config', '--quiet')
  if (process.argv.includes('--check')) {
    console.log('Configuration valide. Aucun conteneur lancé.')
  } else {
    checkLocalEngine()
    compose('Construction de l’image Docker', 'build', 'app')
    created = true
    compose('Démarrage et vérification de disponibilité', 'up', '--no-build', '--wait', '--wait-timeout', '180')
    compose('État des migrations', 'exec','-T','app','node','node_modules/prisma/build/index.js','migrate','status')
    compose('Schéma de connexion', 'exec','-T','app','node','scripts/check-auth-db.mjs')
    compose('Session, sources, droits, CRM et panne IA', 'exec','-T','app','node','smoke.mjs')
    compose('Redémarrage de l’application', 'restart','app')
    compose('Disponibilité après redémarrage', 'up','--no-build','--wait','--wait-timeout','180')
    compose('Persistance des brouillons et des prospects', 'exec','-T','app','node','smoke.mjs','--persist')
    console.log('Parcours HTTP réussi avec PostgreSQL et fournisseur fictif.')
  }
} catch (error) {
  console.error('Échec de la recette — ' + error.message)
  process.exitCode = 1
} finally {
  if (created) {
    // The random project owns its own temporary volume. Never touch another stack.
    try { compose('Nettoyage du projet temporaire ' + project, 'down','--volumes') }
    catch {
      console.error('Nettoyage incomplet pour ' + project)
      process.exitCode = 1
    }
  }
}
