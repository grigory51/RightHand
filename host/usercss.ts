import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'

export async function serveUserCss(css: string) {
  if (!css.startsWith('/* ==UserStyle==') || css.length > 128000)
    throw Error('Invalid UserCSS export')
  const path = '/' + randomUUID() + '/RightHand.user.css'
  let host: string
  const server = createServer((request, response) => {
    if (
      request.headers.host !== host ||
      request.url !== path ||
      (request.method !== 'GET' && request.method !== 'HEAD')
    ) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {
      'Content-Type': 'text/css; charset=utf-8',
      'Content-Length': Buffer.byteLength(css),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'",
      'Connection': 'close',
    })
    response.end(css)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw Error('Unable to serve UserCSS on loopback')
  }
  host = '127.0.0.1:' + address.port
  // Stylus fetches the stylesheet again from the installation page.
  const timer = setTimeout(close, 120000)
  function close() {
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
    css = ''
  }
  return { url: 'http://' + host + path, close }
}
