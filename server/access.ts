import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'

const COOKIE = 'karaokej-host'
/** Over HTTPS. A separate name, because browsers don't let a site's HTTP address replace a secure cookie. */
const SECURE_COOKIE = 'karaokej-host-secure'
const COOKIE_MAX_AGE = Temporal.Duration.from({ days: 365 })

/** Compares without revealing, through timing, how much of a guess was right. */
function sameText(a: string, b: string): boolean {
  const digest = (text: string) => createHash('sha256').update(text).digest()
  return timingSafeEqual(digest(a), digest(b))
}

const tokenFor = (password: string) => createHmac('sha256', password).update(COOKIE).digest('hex')

/**
 * Whether a WebSocket may be opened by the page that the request says it is from. Browsers stop websites
 * from reading each other's pages, but not from opening WebSockets to each other.
 */
export function isAllowedOrigin(headers: Headers, publicUrl: string | null): boolean {
  const text = headers.get('origin')
  // Browsers always send one, so this is another kind of program.
  if (text === null) return true
  const origin = URL.parse(text)
  // Only web pages: sandboxed ones send "null", and extensions have their own protocols.
  if (origin?.protocol !== 'http:' && origin?.protocol !== 'https:') return false
  // Read with the origin's protocol, which leaves out its default port on both sides. The protocols aren't
  // compared: behind a proxy that handles HTTPS, the request reaches us as plain HTTP.
  const isOrigin = (host: string | null | undefined) =>
    !!host && URL.parse(`${origin.protocol}//${host}`)?.host === origin.host
  return (
    isOrigin(headers.get('host')) ||
    // Set by reverse proxies; a website can't set a header for a WebSocket.
    isOrigin(headers.get('x-forwarded-host')?.split(',')[0]) ||
    (publicUrl !== null && URL.parse(publicUrl)?.origin === origin.origin)
  )
}

/**
 * The optional site password. Those who know it are hosts: they can create rooms,
 * and read the library without being in one. Without a password everyone is a host.
 */
export class HostAccess {
  /** Proves that a browser knew the password; a new password makes old cookies useless. */
  private readonly token: string | null

  constructor(password: string | undefined) {
    this.token = password ? tokenFor(password) : null
  }

  isHost(c: Context): boolean {
    const { token } = this
    if (token === null) return true
    return [COOKIE, SECURE_COOKIE].some((name) => sameText(getCookie(c, name) ?? '', token))
  }

  /** Remember this browser as a host if the password is right. */
  login(c: Context, password: unknown): boolean {
    if (this.token === null) return true
    if (typeof password !== 'string' || !sameText(tokenFor(password), this.token)) return false
    // A reverse proxy handles HTTPS, so the request reaches us as plain HTTP.
    const secure = c.req.header('x-forwarded-proto') === 'https' || new URL(c.req.url).protocol === 'https:'
    setCookie(c, secure ? SECURE_COOKIE : COOKIE, this.token, {
      path: '/',
      httpOnly: true,
      sameSite: 'Strict',
      secure,
      maxAge: COOKIE_MAX_AGE.total('seconds'),
    })
    return true
  }
}
