// Runs ONLY inside compose.recette.yaml. No remote target, browser or LinkedIn calls.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {PrismaClient} from '@prisma/client'
import bcrypt from 'bcryptjs'

const url = new URL(process.env.DATABASE_URL)
assert.equal(url.host,'db:5432')
assert.equal(url.pathname,'/linke_qa')
assert.equal(process.env.GLM_API_URL,'http://fixture:8080/chat/completions')
const db = new PrismaClient()
const address = 'http://127.0.0.1:10000/api/'
const password = randomBytes(32).toString('hex')
const passwordHash = await bcrypt.hash(password,10)
const headers = {'content-type':'application/json'}
const teamId = 'qa-a'
const page = {teamId, voice:'dsig'}
const personal = {teamId, voice:'sekouna'}
async function login(id) {
  const email = id+'@example.invalid'
  await db.user.upsert({where:{id},create:{id,email,passwordHash},update:{passwordHash}})
  const res = await fetch(address+'auth/login',{method:'POST',headers,body:JSON.stringify({email,password})})
  assert.equal(res.status,200)
  const cookie = res.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie?.startsWith('datasphere_session='))
  return async (action,body={},status=200) => {
    const r=await fetch(address+'editorial',{
      method:'POST',headers:{...headers,cookie},body:JSON.stringify({...page,action,...body})
    })
    assert.equal(r.status,status,action+' HTTP '+r.status)
    return r.json()
  }
}

async function run(){
  assert.equal((await fetch(address+'health')).status,200)
  const worker=await fetch(new URL('/sw.js',address),{redirect:'manual'})
  assert.equal(worker.status,200)
  assert.match(worker.headers.get('content-type') || '',/javascript/i)
  assert.match(await worker.text(),/registration\.unregister\(/)
  for (const endpoint of ['notifications?unread=true','notifications/stream']) {
    const res=await fetch(address+endpoint,{redirect:'manual',signal:AbortSignal.timeout(5000)})
    assert.equal(res.status,401)
  }
  const owner=await login('qa-owner')
  if(process.argv.includes('--persist')){
    for(const scope of [personal,page]){
      const {replies}=await owner('list',scope)
      assert.ok(replies.some(r=>r.status==='approved' && r.editedReply==='Réponse relue'))
    }
    assert.equal((await owner('listLeads')).leads.length,1)
    console.log('OK persistence')
    return
  }
  const writer=await login('qa-writer')
  const validator=await login('qa-validator')
  const other=await login('qa-other')
  for(const [id,ownerId] of [['qa-a','qa-owner'],['qa-b','qa-other']]){
    await db.team.create({data:{id,ownerId,name:id}})
  }
  for(const [userId,role] of [['qa-writer','member'],['qa-validator','admin']]){
    await db.teamMember.create({data:{teamId,userId,role}})
  }
  await writer('list',personal,403)
  await owner('list',{teamId:'qa-b'},403)
  await other('listLeads',{},403)
  await other('import',{origin:'Salon',authorized:true,data:{name:'Alice',company:'Test'}},403)
  await validator('generate',{topic:'Data'},403)
  for(const scope of [personal,page]){
    const personalVoice = scope.voice==='sekouna'
    const author = personalVoice ? owner : writer
    const reviewer = personalVoice ? owner : validator
    const value = personalVoice ? 'Architecture data fictive' : 'Offre data fictive'
    await author('source',{...scope,title:'Data privée',value:'Data en attente'})
    const source=await author('source',{...scope,title:'Data',value})
    await reviewer('approveSource',{...scope,id:source.id})
    const {id}=await author('generate',{...scope,topic:'Data',url:'https://example.invalid/x'})
    await other('edit',{id,revision:0,reply:'Hors espace'},403)
    await other('approve',{teamId:'qa-b',id,revision:0},409)
    const item=(await reviewer('list',scope)).replies.find(r=>r.id===id)
    assert.equal(item.citations[0].quote,value)
    assert.equal(item.citations.length,1)
    await author('copy',{...scope,id,revision:0},409)
    await author('edit',{...scope,id,reply:'Réponse relue',revision:0})
    await reviewer('approve',{...scope,id,revision:0},409)
    await writer('approve',{id,revision:1},403)
    await reviewer('approve',{...scope,id,revision:1})
    await other('copy',{teamId:'qa-b',id,revision:2},409)
    await author('edit',{...scope,id,reply:'Modification tardive',revision:2},409)
    assert.equal((await reviewer('copy',{...scope,id,revision:2})).text,'Réponse relue')
    const audits=await db.auditLog.findMany({where:{targetId:id,action:'editorial.approve'}})
    assert.equal(audits.length,1)
    assert.equal(audits[0].actorId,personalVoice?'qa-owner':'qa-validator')
    assert.equal(audits[0].actorEmail,'')
    assert.deepEqual(JSON.parse(audits[0].details),scope)
  }
  const data='nom,entreprise,poste,email\nAlice,Test,DSI,a@example.invalid\nAlice,Test,DSI,A@example.invalid'
  const result=await writer('import',{authorized:true,origin:'Salon fictif',data})
  assert.deepEqual(result,{added:1,duplicates:1})
  const lead=(await writer('listLeads')).leads[0]
  assert.equal(lead.origin,'Salon fictif')
  assert.ok(lead.qualification.message && lead.qualification.next && lead.qualification.reasons.length)
  assert.equal((await owner('listLeads',personal)).leads.length,0)
  assert.equal((await other('listLeads',{teamId:'qa-b'})).leads.length,0)
  assert.ok(!('leads' in await writer('list')))
  assert.ok(!('docs' in await writer('listLeads')))
  const manual = {name:'Alice',company:'Test',email:'a@example.invalid'}
  const duplicate = await writer('import',{origin:'Ajout manuel',authorized:true,data:manual})
  assert.deepEqual(duplicate,{added:0,duplicates:1})
  const independent = await other('import',{teamId:'qa-b',origin:'Autre salon',authorized:true,data:manual})
  assert.deepEqual(independent,{added:1,duplicates:0})
  assert.equal((await owner('listLeads')).leads[0].origin,'Salon fictif')
  await writer('generate',{topic:'Panne data'},503)
  assert.equal((await writer('list')).replies.length,1)
  await db.teamMember.delete({where:{teamId_userId:{teamId,userId:'qa-writer'}}})
  await writer('list',{},403)
  await writer('listLeads',{},403)
  await writer('generate',{topic:'Data'},403)
  console.log('OK login, sources, isolation, edit, review, copy API, audit, import, provider failure')
}
try { await run() } finally { await db.$disconnect() }
