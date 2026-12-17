'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { copyApprovedText } from '@/lib/editorial-copy'

type Space = { teamId: string; voice: string; name: string; write: boolean; review: boolean }
type Item = {
  id: string; revision: number; status: string; sourceUrl?: string
  generatedReply: string; editedReply?: string; commenterText: string; warning?: string
  citations: {id:string; title:string; quote:string}[]
}
type Data = {
  docs: { id:string; documentTitle:string; approvedAt?:string; value:string }[]
  replies: Item[]
  leads: { id:string; name:string; company?:string; title?:string; origin:string; score:number
    qualification:{ reasons:string[]; message:string; next:string } }[]
}
type Payload = Record<string,unknown>
const panel = 'space-y-3 rounded-xl border bg-card p-4 text-sm shadow-sm'
const voiceName = (s: Space) => s.voice === 'sekouna' ? 'Sekouna Kaba' : 'Page DSIG'

async function api(body?: Payload) {
  const res = await fetch('/api/editorial', body ? {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body)
  } : { cache:'no-store' })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Opération interrompue.')
  return data
}

export function EditorialWorkspace({ crm = false }: {crm?:boolean}) {
  const [spaces,setSpaces] = useState<Space[]>([])
  const [current,select] = useState(0)
  const [notice,setNotice] = useState('Chargement des espaces…')
  useEffect(() => {
    api().then(items => {
      setSpaces(items)
      setNotice(items.length ? '' : 'Aucune identité autorisée pour ce compte. Contactez le propriétaire.')
    }).catch(() => setNotice('Impossible de charger les identités. Vérifiez votre connexion.'))
  },[])
  return <section className="space-y-4 pb-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-semibold">{crm ? 'Qualification des prospects' : 'Commentaires'}</h2>
      {spaces.length > 0 && <label>Identité et espace
        <select value={current} onChange={e => select(Number(e.target.value))}
          className="ml-2 max-w-full rounded-lg border bg-background p-2 text-sm">
          {spaces.map((s,i) => <option value={i} key={i}>{voiceName(s)} · {s.name}</option>)}
        </select>
      </label>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {spaces[current] && <Desk key={current} space={spaces[current]} crm={crm}/>}
  </section>
}

function Desk({space,crm}:{space:Space;crm:boolean}) {
  const [data,setData] = useState<Data>()
  const [busy,setBusy] = useState(false)
  const [notice,setNotice] = useState('')
  const {teamId,voice,write,review} = space
  const refresh = useCallback(async () => {
    try {
      const current = await api({teamId,voice,action:crm ? 'listLeads' : 'list'})
      setData({ docs:[], replies:[], leads:[], ...current })
    }
    catch { setData(undefined); setNotice('Lecture impossible. Vérifiez vos accès.') }
  },[teamId,voice,crm])
  useEffect(() => { void refresh() },[refresh])
  async function run(body:Payload, form?:HTMLFormElement) {
    setBusy(true)
    setNotice('')
    try {
      const result = await api({ ...body, teamId, voice })
      if (body.action === 'copy') {
        await copyApprovedText(result.text)
        setNotice('Brouillon copié.')
        return
      }
      form?.reset()
      setNotice(body.action === 'import'
        ? result.added + ' ajouté(s) · ' + result.duplicates + ' doublon(s) ignoré(s).'
        : 'Enregistré.')
      await refresh()
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Échec de la demande.') }
    finally { setBusy(false) }
  }
  return <>
    <div className="flex items-center justify-between gap-2 text-sm">
      <span>{write && review ? 'Propriétaire' : write ? 'Rédacteur' : 'Validateur'} · Aucun envoi automatique</span>
      <Button variant="outline" disabled={busy} onClick={refresh}>Actualiser</Button>
    </div>
    <div role="status" className="text-sm font-medium">{busy ? 'Traitement en cours…' : notice}</div>
    {data && <fieldset className="min-w-0 space-y-4" disabled={busy}>
      {crm ? <>
        {write && <form className={panel} onSubmit={async e => {
          e.preventDefault()
          const form = e.currentTarget
          const fd = new FormData(form)
          const file = fd.get('file') as File
          if (file.size > 200000) return setNotice('CSV trop volumineux (200 ko maximum).')
          const row = Object.fromEntries(['name','company','title','email','linkedinUrl'].map(k => [k,fd.get(k)]))
          await run({ action:'import', authorized:fd.has('authorized'), origin:fd.get('origin'),
            data:file.name ? await file.text() : row },form)
        }}>
          <h3 className="font-semibold">Ajouter une fiche ou importer un CSV</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {Object.entries({name:'Nom',company:'Entreprise',title:'Poste',email:'Email',linkedinUrl:'URL LinkedIn'}).map(([k,label]) =>
              <label key={k}>{label}<Input name={k}/></label>)}
            <label>Provenance obligatoire<Input required name="origin" maxLength={200}/></label>
          </div>
          <p>Indiquez le nom et au moins une entreprise, un email ou un profil. Un fichier sélectionné remplace la fiche.</p>
          <label>CSV UTF-8 · 200 lignes maximum<Input name="file" type="file" accept=".csv,text/csv"/></label>
          <code className="break-all">nom,entreprise,poste,email,linkedin,provenance</code>
          <label className="flex gap-2"><input type="checkbox" name="authorized" required/>Je confirme être autorisé à importer ces prospects.</label>
          <Button>Qualifier</Button>
        </form>}
        {data.leads.map(p => <article className={panel} key={p.id}>
          <h3 className="font-semibold">{[p.name,p.title,p.company,p.score+'/100'].filter(Boolean).join(' · ')}</h3>
          <p>Provenance · {p.origin}</p><p>{p.qualification.reasons.join(' · ')}</p>
          <blockquote className="border-l-2 pl-3">{p.qualification.message}</blockquote>
          <p>{p.qualification.next}</p>
        </article>)}
      </> : <>
        {write && <form className={panel} onSubmit={e => {
          e.preventDefault()
          void run({action:'generate',...Object.fromEntries(new FormData(e.currentTarget))},e.currentTarget)
        }}>
          <label>Commentaire ou sujet<Textarea name="topic" required maxLength={3500} rows={4}/></label>
          <label>Lien facultatif, conservé sans consultation<Input type="url" name="url"/></label>
          <Button>Générer avec {voiceName(space)}</Button>
        </form>}
        <details className={panel}>
          <summary className="cursor-pointer">Documents de référence · {data.docs.filter(d => d.approvedAt).length} approuvés</summary>
          {write && <form className="space-y-2" onSubmit={e => {
            e.preventDefault()
            void run({action:'source',...Object.fromEntries(new FormData(e.currentTarget))},e.currentTarget)
          }}>
            <label>Titre<Input name="title" required maxLength={120}/></label>
            <label>Extrait autorisé pour cette identité et son fournisseur IA<Textarea name="value" required maxLength={2400}/></label>
            <Button>Soumettre pour approbation</Button>
          </form>}
          {data.docs.map(d => <div key={d.id} className="space-y-2 border-t pt-2">
            <strong>{d.documentTitle} · {d.approvedAt ? 'Approuvé' : 'En attente'}</strong>
            <p className="whitespace-pre-wrap">{d.value}</p>
            {!d.approvedAt && review && <Button onClick={() => run({action:'approveSource',id:d.id})}>Approuver la source</Button>}
          </div>)}
        </details>
        {data.replies.map(r => <Reply key={r.id + '/' + r.revision} item={r} space={space} run={run}/>)}
      </>}
    </fieldset>}
  </>
}

function Reply({item:r,space,run}:{item:Item;space:Space;run:(body:Payload)=>Promise<void>}) {
  const original = r.editedReply ?? r.generatedReply
  const [value,setValue] = useState(original)
  const version = { id:r.id,revision:r.revision }
  const done = r.status === 'approved'
  return <article className={panel}>
    <h3 className="font-semibold">{voiceName(space)} · {done ? 'Validé' : 'Brouillon'}</h3>
    <p>{r.commenterText}</p>
    {r.sourceUrl && <a className="block truncate underline" href={r.sourceUrl} rel="noreferrer" target="_blank">{r.sourceUrl}</a>}
    <Textarea aria-label="Réponse" value={value} rows={5} maxLength={2000}
      readOnly={done || !space.write} onChange={e => setValue(e.target.value)}/>
    <strong>Sources utilisées pour la génération</strong>
    {r.citations.map((c,i) => <blockquote key={i} className="border-l-2 pl-3">{c.title} · « {c.quote} »</blockquote>)}
    {r.warning && <p className="font-medium text-amber-700 dark:text-amber-300">{r.warning}</p>}
    <p>Vérifiez les affirmations et les modifications avant validation.</p>
    <div className="flex flex-wrap gap-2">
      {!done && space.write && <Button variant="outline" disabled={value===original || !value.trim()}
        onClick={() => run({...version,action:'edit',reply:value})}>Enregistrer les modifications</Button>}
      {!done && space.review && <Button disabled={value!==original} onClick={() => run({...version,action:'approve'})}>Valider</Button>}
      {done && <Button onClick={() => run({...version,action:'copy'})}>Copier</Button>}
    </div>
  </article>
}
