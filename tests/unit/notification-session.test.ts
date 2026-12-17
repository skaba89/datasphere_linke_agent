import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { NextRequest } from 'next/server'
import { middleware } from '@/middleware'
import { watchInbox } from '@/lib/notification-polling'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each([401,403])('arrête les appels de notification après un refus %i',async status=>{
  vi.useFakeTimers()
  const fetcher=vi.fn().mockResolvedValue(new Response(null,{status}))
  vi.stubGlobal('fetch',fetcher)
  const onData=vi.fn()
  const expired=vi.fn()
  const stop=watchInbox(onData,expired)
  await vi.advanceTimersByTimeAsync(180000)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher.mock.calls[0][0]).toBe('/api/notifications')
  expect(fetcher.mock.calls[0][1].credentials).toBe('same-origin')
  expect(expired).toHaveBeenCalledOnce()
  expect(onData).not.toHaveBeenCalled()
  stop()
})

it('réessaie une erreur temporaire et annule le minuteur à la déconnexion',async()=>{
  vi.useFakeTimers()
  const fetcher=vi.fn().mockResolvedValueOnce(new Response(null,{status:503}))
    .mockResolvedValueOnce(Response.json({success:true, data:[],unreadCount:0}))
  vi.stubGlobal('fetch',fetcher)
  const onData=vi.fn()
  const stop=watchInbox(onData,vi.fn())
  await vi.advanceTimersByTimeAsync(31000)
  expect(onData).toHaveBeenCalledWith([],0)
  stop()
  await vi.advanceTimersByTimeAsync(90000)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('ignore les données arrivées après la fin de session',async()=>{
  vi.useFakeTimers()
  let respond!: (r:Response)=>void
  const fetcher=vi.fn().mockReturnValue(new Promise<Response>(resolve=>{respond=resolve}))
  vi.stubGlobal('fetch',fetcher)
  const onData=vi.fn()
  const stop=watchInbox(onData,vi.fn())
  stop()
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true)
  respond(Response.json({success:true,data:[],unreadCount:2}))
  await vi.advanceTimersByTimeAsync(90000)
  expect(onData).not.toHaveBeenCalled()
  expect(fetcher).toHaveBeenCalledOnce()
})

it('laisse passer le script de retrait sans ouvrir les pages protégées',async()=>{
  const script=await middleware(new NextRequest('https://example.invalid/sw.js'))
  expect(script.headers.get('location')).toBeNull()
  expect(script.headers.get('x-middleware-next')).toBe('1')
  const dashboard=await middleware(new NextRequest('https://example.invalid/settings'))
  expect(dashboard.headers.get('location')).toContain('/login')
})

it('retire uniquement son propre service worker sans interception ni effacement',async()=>{
  const handlers:Record<string,(event:{waitUntil:(p:Promise<unknown>)=>void})=>void>={}
  const worker={
    addEventListener:(name:string,fn:typeof handlers[string])=>{handlers[name]=fn},
    skipWaiting:vi.fn().mockResolvedValue(undefined),
    registration:{unregister:vi.fn().mockResolvedValue(true)}
  }
  runInNewContext(readFileSync('public/sw.js','utf8'),{self:worker})
  expect(Object.keys(handlers)).toEqual(['install','activate'])
  const pending:Promise<unknown>[]=[]
  for(const name of ['install','activate']) handlers[name]({waitUntil:p=>pending.push(p)})
  await Promise.all(pending)
  expect(worker.registration.unregister).toHaveBeenCalledOnce()
})
