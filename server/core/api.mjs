import { sessionFor } from './auth.mjs'
import { fail } from './access.mjs'

export const statuses={VALIDATION:400,UNAUTHORIZED:401,FORBIDDEN:403,CHANNEL_CLOSED:403,NOT_FOUND:404,
  OFFER_CHANGED:409,OUT_OF_STOCK:409,INVALID_STATE:409,DUPLICATE:409,CONFLICT:409,KEY_REUSED:409,
  RATE_LIMIT:429,UNAVAILABLE:503,INTERNAL:500}
export const headers={
  'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','X-Frame-Options':'DENY',
  'Content-Security-Policy':"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'"
}
export function dispatch(shop,req,body,desk,throttle) {
  const channel=desk?'desk':'web'
  const name='shop_'+channel+'_'+shop.installId
  const raw=req.headers.cookie?.split(/;\s*/).find(pair=>pair.startsWith(name+'='))?.slice(name.length+1)
  if (typeof body.action!=='string') fail('VALIDATION')
  if (!desk&&shop.mode==='closed') fail('CHANNEL_CLOSED')
  const {session,actor}=sessionFor(shop,channel,raw,body.action==='session.get')
  const csrf=req.headers['x-csrf-token']
  if (shop.isWrite(body.action)&&csrf!==session.csrf) fail('FORBIDDEN')
  // Another tab may have changed the cookie since this view was mounted.
  if (body.action!=='session.get'&&csrf!==undefined&&csrf!==session.csrf) fail('UNAUTHORIZED')
  const limited=['auth.login','auth.accept','auth.restore','team.invite','team.update'].includes(body.action)
  if (limited&&throttle.blocked()) fail('RATE_LIMIT')
  const result=shop.invoke(actor,body,session)
  if (limited&&!result.ok) throttle.add()
  const changed=session.next??session
  let cookie
  if (result.ok&&changed.raw) {
    const attrs='; Path='+(desk?'/admin':'/')+'; Max-Age='+Math.floor(changed.ttl/1000)+'; HttpOnly; SameSite=Strict'
    cookie=name+'='+changed.raw+attrs+(req.socket.encrypted?'; Secure':'')
  }
  return {result,cookie}
}
