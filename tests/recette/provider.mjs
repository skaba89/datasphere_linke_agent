import http from 'node:http'
import { pathToFileURL } from 'node:url'

export function createProvider() {
  return http.createServer(async (req,res) => {
    res.setHeader('content-type','application/json')
    if (req.url === '/models') return res.end('{"data":[{"id":"fixture"}]}')
    let raw = ''
    for await (const chunk of req) raw += chunk
    try {
      const {messages} = JSON.parse(raw)
      const {commentaire,documents} = JSON.parse(messages[1].content)
      const dsig = messages[0].content.startsWith('Page DSIG')
      const expected = dsig ? 'Offre data fictive' : 'Architecture data fictive'
      if (commentaire === 'Panne data' || documents.length !== 1 || documents[0].value !== expected) {
        res.writeHead(503)
        return res.end('{}')
      }
      const answer = { reply:dsig ? 'Nous proposons un atelier.' : 'Je recommande un test.',
        citations:[{id:documents[0].id,quote:expected}],limits:'' }
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}))
    } catch {
      res.writeHead(400)
      res.end('{}')
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createProvider().listen(8080)
}
