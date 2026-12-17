// UTF-8 CSV with quoted fields, doubled quotes, LF and CRLF.
export function parseContacts(input) {
  const csv = input.replace(/^\uFEFF/, '')
  const separator = csv.split(/\r?\n/, 1)[0].includes(';') ? ';' : ','
  const rows = []
  let row = [], value = '', quoted = false, closed = false
  for (let i = 0; i <= csv.length; i++) {
    const c = csv[i] ?? '\n'
    if (quoted) {
      if (c !== '"') value += c
      else if (csv[i + 1] === '"') { value += '"'; i++ }
      else { quoted = false; closed = true }
    } else if (c === separator || c === '\n' || c === '\r') {
      row.push(value.trim())
      value = ''
      closed = false
      if (c !== separator) {
        if (row.some(Boolean)) rows.push(row)
        row = []
      }
    } else if (!value && !closed && c === '"') quoted = true
    else if (closed || c === '"') throw new Error('CSV')
    else value += c
    if (row.length > 6 || rows.length > 201) throw new Error('CSV')
  }
  if (quoted || rows.length < 2) throw new Error('CSV')
  const aliases = new Map([
    ['nom','name'], ['entreprise','company'], ['poste','title'],
    ['linkedin','linkedinUrl'], ['linkedinurl','linkedinUrl'], ['provenance','origin']
  ])
  const keys = rows.shift().map(k => aliases.get(k.toLowerCase()) ?? k.toLowerCase())
  if (new Set(keys).size !== keys.length || !keys.includes('name') ||
      keys.some(k => !['name','company','title','email','linkedinUrl','origin'].includes(k))) {
    throw new Error('CSV')
  }
  return rows.map(fields => {
    if (fields.length !== keys.length) throw new Error('CSV')
    return Object.fromEntries(keys.map((k,i) => [k, fields[i]]))
  })
}

export function qualify({name, company, title, email, linkedinUrl, origin}) {
  const normalize = s => s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim()
  const reasons = []
  let score = 0
  if (company) { score += 20; reasons.push('Entreprise identifiée (+20)') }
  if (email || linkedinUrl) { score += 20; reasons.push('Coordonnées disponibles (+20)') }
  if (/\b(data|ia|ai|saas|si|cloud|cyber\w*|dsi|cto|cdo)\b/i.test(title)) {
    score += 35
    reasons.push('Fonction liée aux offres data ou SI (+35)')
  }
  if (/\b(direct\w*|responsable|head|chief|cto|cdo|dsi)\b/i.test(title)) {
    score += 25
    reasons.push('Responsabilités de décision possibles (+25)')
  }
  return {
    name, company: company || null, title: title || null, email: email.toLowerCase() || null,
    linkedinUrl: linkedinUrl.toLowerCase().replace(/^https:\/\/(?:[a-z]+\.)?linkedin\.com/, 'https://www.linkedin.com').split(/[?#]/)[0].replace(/\/$/,'') || null,
    contactKey: company ? JSON.stringify([normalize(name),normalize(company)]) : null,
    origin, score, qualification: {
      reasons: reasons.length ? reasons : ['Informations insuffisantes'],
      message: 'Bonjour ' + name + ', quel est votre principal enjeu autour des données' +
        (company ? ' chez ' + company : '') + ' cette année ?',
      next: score >= 60 ? 'Relire et personnaliser le message avant une prise de contact manuelle.' :
        'Confirmer la fonction et le besoin avant tout contact.'
    }
  }
}

export function rankDocuments(topic, docs) {
  const tokens = s => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'')
    .match(/[\p{L}\d]{2,}/gu) ?? []
  const stop = new Set('le la les une des un et de du dans que qui ce cette sur est en par ou a au aux pour comment avec vous nous votre quel quels quelle se mon ma mes son sa'.split(' '))
  const terms = [...new Set(tokens(topic).filter(t => !stop.has(t)))]
  return docs.map(doc => {
    const words = new Set(tokens(doc.documentTitle + ' ' + doc.value))
    return { doc, score: terms.filter(t => words.has(t)).length }
  }).filter(item => item.score > 0).sort((a,b) => b.score - a.score)
    .slice(0,4).map(({doc}) => doc)
}
