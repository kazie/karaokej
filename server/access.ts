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
 * The optional site password. Those who know it are hosts: they can create
 * rooms and use the main room. Without a password everyone is a host.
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
