import { afterEach, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'
import { inspectAuth } from '../../scripts/diagnose-auth.mjs'
import { POST as login } from '@/app/api/auth/login/route'
import { POST as register } from '@/app/api/auth/register/route'
import { GET as health } from '@/app/api/health/route'
import { db } from '@/lib/db'
import { setSessionCookie } from '@/lib/auth'

vi.mock('@/lib/db', () => ({ db: { user: {findUnique:vi.fn(),create:vi.fn()}, $queryRaw:vi.fn() } }))
vi.mock('@/lib/auth', () => ({ setSessionCookie:vi.fn() }))
vi.mock('@/lib/email', () => ({ sendWelcomeEmail:vi.fn() }))
vi.mock('@/lib/affiliate', () => ({ ensureReferralCode:vi.fn(),processReferralOnSignup:vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ applyRateLimit:()=>({allowed:true}), RATE_LIMITS:{register:{}},rateLimitHeaders:vi.fn() }))

const missingHash = Object.assign(new Error('User.passwordHash — private database details'),{code:'P2022'})
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})

it('détecte la colonne absente malgré un historique de migration complet', async () => {
  vi.stubEnv('JWT_SECRET','s'.repeat(40))
  vi.mocked(db.$queryRaw).mockResolvedValueOnce([{ready:true}]).mockRejectedValueOnce(missingHash)
  const res = await health()
  expect(res.status).toBe(503)
  expect(await res.json()).toEqual({status:'unavailable'})
  const probe = String(vi.mocked(db.$queryRaw).mock.calls[1][0])
  expect(probe).toContain('u."passwordHash"')
  expect(probe).toContain('LIMIT 0')
})

it('ne crée pas de session et ne divulgue pas le détail de P2022',async()=>{
  vi.mocked(db.user.findUnique).mockRejectedValue(missingHash)
  const res=await login(new Request('http://localhost/api/auth/login',{
    method:'POST',body:JSON.stringify({email:'qa@example.invalid',password:'test'})
  }))
  expect(res.status).toBe(503)
  expect(await res.json()).toEqual({success:false,error:'Connexion indisponible.'})
  expect(setSessionCookie).not.toHaveBeenCalled()
})

it('empêche toute session si le second facteur est activé mais incomplet',async()=>{
  const {default:bcrypt}=await import('bcryptjs')
  const password='secret-fictif-qa'
  vi.mocked(db.user.findUnique).mockResolvedValue({
    id:'qa', passwordHash:await bcrypt.hash(password,4), twoFactorEnabled:true, twoFactorSecret:null
  } as never)
  const res=await login(new Request('http://localhost/api/auth/login',{
    method:'POST',body:JSON.stringify({email:'qa@example.invalid',password})
  }))
  expect(res.status).toBe(503)
  expect(setSessionCookie).not.toHaveBeenCalled()
})

it('ne renvoie pas le message Prisma si la création du compte échoue',async()=>{
  vi.mocked(db.user.findUnique).mockResolvedValue(null)
  vi.mocked(db.user.create).mockRejectedValue(missingHash)
  const res=await register(new Request('http://localhost/api/auth/register',{
    method:'POST',body:JSON.stringify({email:'qa@example.invalid',password:'test-fictif-qa'})
  }))
  expect(res.status).toBe(503)
  expect(await res.json()).toEqual({success:false,error:'Inscription indisponible.'})
  expect(setSessionCookie).not.toHaveBeenCalled()
})

it('repère une ancienne colonne de mot de passe sans sortir de lignes utilisateur',async()=>{
  const columns = Prisma.dmmf.datamodel.models.find(m=>m.name==='User')!.fields
    .filter(field=>field.kind==='scalar' && field.name!=='passwordHash')
    .map(field=>({name:field.name,isText:true}))
  const tx = {
    $executeRaw:vi.fn(),
    $queryRaw:vi.fn().mockResolvedValueOnce([{userTable:true,ledger:true,publicSchema:true}])
      .mockResolvedValueOnce([...columns,{name:'password_hash',isText:true}])
      .mockResolvedValueOnce([{initialApplied:true,failedOrRunning:false}])
  }
  const report=await inspectAuth(tx)
  expect(tx.$executeRaw.mock.calls[0][0][0]).toBe('SET TRANSACTION READ ONLY')
  expect(report.missing).toEqual(['passwordHash'])
  expect(report.alternatePasswordColumn).toBe(true)
  expect(report.history.initialApplied).toBe(true)
  expect(JSON.stringify(report)).not.toContain('password_hash')
  for(const [query] of tx.$queryRaw.mock.calls) expect(String(query)).not.toMatch(/FROM\s+"User"/i)
})

it('gère une base vide sans interroger une table de migrations absente',async()=>{
  const tx = {
    $executeRaw:vi.fn(),
    $queryRaw:vi.fn().mockResolvedValueOnce([{userTable:false,ledger:false,publicSchema:true}]).mockResolvedValueOnce([])
  }
  const report=await inspectAuth(tx)
  expect(report.history).toBeNull()
  expect(report.passwordHash).toBe('missing')
  expect(tx.$queryRaw).toHaveBeenCalledTimes(2)
})
