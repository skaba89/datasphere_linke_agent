import { afterEach, expect, it, vi } from 'vitest'
import bcrypt from 'bcryptjs'
import { randomBytes } from 'node:crypto'
import { POST as login } from '@/app/api/auth/login/route'
import { POST } from '@/app/api/editorial/route'
import { db } from '@/lib/db'
import { once } from 'node:events'
import { createProvider } from '../recette/provider.mjs'
import { compose } from '@/lib/editorial'
import { copyApprovedText } from '@/lib/editorial-copy'

const jar = vi.hoisted(() => new Map<string,string>())
vi.mock('next/headers',()=>({
  cookies:async()=>({
    set:(key:string,value:string)=>jar.set(key,value),
    get:(key:string)=>({value:jar.get(key)})
  })
}))
vi.mock('@/lib/db',()=>({db:{user:{findUnique:vi.fn()},$transaction:vi.fn()}}))

afterEach(()=>{
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  jar.clear()
})

it('teste les deux voix et la panne HTTP sur le serveur GLM fictif de recette',async()=>{
  for (const key of ['GEMINI_API_KEY','OPENROUTER_API_KEY','ZAI_API_KEY','GROQ_API_KEY','ENABLE_ZAI_SDK_FALLBACK']) {
    vi.stubEnv(key,'')
  }
  const server=createProvider().listen(0,'127.0.0.1')
  await once(server,'listening')
  try {
    const address=server.address()
    if (!address || typeof address==='string') throw new Error('Port de recette introuvable')
    vi.stubEnv('GLM_API_KEY','fixture-only')
    vi.stubEnv('GLM_API_URL','http://127.0.0.1:'+address.port+'/chat/completions')
    for (const voice of ['dsig','sekouna'] as const) {
      const doc={ id:voice, documentTitle:'Data', value:voice==='dsig'?'Offre data fictive':'Architecture data fictive' }
      const cmd={action:'generate' as const,voice,teamId:'a',topic:'Data',url:''}
      const draft=await compose(cmd,[doc])
      expect(draft.citations).toEqual([{id:voice,title:'Data',quote:doc.value}])
      expect(draft.generatedReply).toBe(voice==='dsig'?'Nous proposons un atelier.':'Je recommande un test.')
      await expect(compose({...cmd,topic:'Panne data'},[doc])).rejects.toMatchObject({status:503})
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
})

it('ne signale pas une copie réussie si le texte manque ou si le navigateur refuse',async()=>{
  const writeText=vi.fn().mockRejectedValue(new Error('denied'))
  vi.stubGlobal('navigator',{clipboard:{writeText}})
  await expect(copyApprovedText(undefined)).rejects.toThrow('introuvable')
  expect(writeText).not.toHaveBeenCalled()
  await expect(copyApprovedText('Texte')).rejects.toThrow('Presse-papiers inaccessible')
  expect(writeText).toHaveBeenCalledTimes(1)
})

it('enchaîne connexion, cookie signé, IA, modification, validation et copie avec doublures Prisma, HTTP et presse-papiers',async()=>{
  const writeText=vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator',{clipboard:{writeText}})
  for (const key of ['GEMINI_API_KEY','GLM_API_KEY','ZAI_API_KEY','GROQ_API_KEY','ENABLE_ZAI_SDK_FALLBACK']) {
    vi.stubEnv(key,'')
  }
  vi.stubEnv('OPENROUTER_API_KEY','fixture')
  vi.stubEnv('SEKOUNA_USER_ID','owner')
  vi.stubEnv('DSIG_TEAM_IDS','a')
  vi.stubEnv('JWT_SECRET',randomBytes(32).toString('hex'))
  const password=randomBytes(16).toString('hex')
  const email='alice@example.invalid'
  const passwordHash=await bcrypt.hash(password,4)
  vi.mocked(db.user.findUnique).mockResolvedValue({id:'owner',email,passwordHash} as never)
  const request=(body:unknown)=>new Request('http://localhost/',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  })
  expect((await login(request({email,password}))).status).toBe(200)
  expect(jar.get('datasphere_session')).toMatch(/^v2\.owner\./)
  const audit=vi.fn()
  const create=vi.fn()
  const tx={
    team:{findMany:vi.fn().mockResolvedValue([{id:'a',ownerId:'owner',members:[]}])},
    auditLog:{create:audit},
    agentMemory:{findMany:vi.fn(({where})=>[{
      id:where.voice,documentTitle:'Data',value:'Data '+where.voice
    }])},
    commentReply:{
      create,
      updateMany:vi.fn().mockResolvedValue({count:1}),
      findFirst:vi.fn(({where})=>({editedReply:'Relu '+where.voice}))
    }
  }
  vi.mocked(db.$transaction).mockImplementation(async fn=>fn(tx as never))
  vi.stubGlobal('fetch',vi.fn(async (_url,init)=>{
    const {messages}=JSON.parse(init.body)
    const {documents}=JSON.parse(messages[1].content)
    const [source]=documents
    const content=JSON.stringify({
      reply:'Point de vue '+source.id,citations:[{id:source.id,quote:source.value}],limits:''
    })
    return Response.json({choices:[{message:{content}}]})
  }))
  for (const voice of ['sekouna','dsig']){
    const call=(action:string,data:object)=>POST(request({action,teamId:'a',voice,...data}))
    create.mockResolvedValueOnce({id:voice})
    const generated=await call('generate',{topic:'Data'})
    expect(generated.status).toBe(200)
    const {id}=await generated.json()
    expect(create.mock.calls.at(-1)?.[0].data.generatedReply).toBe('Point de vue '+voice)
    expect((await call('edit',{id,revision:0,reply:'Relu '+voice})).status).toBe(200)
    expect((await call('approve',{id,revision:1})).status).toBe(200)
    const copy=await call('copy',{id,revision:2})
    expect(copy.status).toBe(200)
    await copyApprovedText((await copy.json()).text)
    expect(writeText).toHaveBeenLastCalledWith('Relu '+voice)
  }
  expect(writeText).toHaveBeenCalledTimes(2)
  expect(audit).toHaveBeenCalledTimes(2)
  vi.stubEnv('OPENROUTER_API_KEY','')
  const body={action:'generate',teamId:'a',voice:'dsig',topic:'Data'}
  expect((await POST(request(body))).status).toBe(503)
  expect(create).toHaveBeenCalledTimes(2)
  jar.set('datasphere_session','invalid')
  expect((await POST(request(body))).status).toBe(401)
})
