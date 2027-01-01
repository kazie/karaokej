import { describe, expect, it } from 'vitest'
import { isAllowedOrigin } from '../../server/access'

const allowed = (headers: Record<string, string>, publicUrl: string | null = null) =>
  isAllowedOrigin(new Headers(headers), publicUrl)

describe('which origins may connect', () => {
  it('lets in programs, which send no origin', () => {
    expect(allowed({ host: 'karaoke.lan:3000' })).toBe(true)
  })

  it('lets in the address that the server was reached on', () => {
    const host = 'karaoke.lan:3000'
    expect(allowed({ origin: 'http://karaoke.lan:3000', host })).toBe(true)
    expect(allowed({ origin: 'http://Karaoke.LAN:3000', host })).toBe(true)
    expect(allowed({ origin: 'http://karaoke.lan:3000', host: 'KARAOKE.lan:3000' })).toBe(true)
    expect(allowed({ origin: 'http://karaoke.lan:8080', host })).toBe(false)
    expect(allowed({ origin: 'http://karaoke.lan', host })).toBe(false)
    expect(allowed({ origin: 'https://evil.example', host })).toBe(false)
    expect(allowed({ origin: 'http://karaoke.lan.evil.example:3000', host })).toBe(false)
  })

  it('leaves out default ports, and the protocol, which a proxy that handles HTTPS changes', () => {
    expect(allowed({ origin: 'https://karaoke.example', host: 'karaoke.example' })).toBe(true)
    expect(allowed({ origin: 'https://karaoke.example', host: 'karaoke.example:443' })).toBe(true)
    expect(allowed({ origin: 'http://karaoke.lan', host: 'karaoke.lan:80' })).toBe(true)
  })

  it('understands IPv6 addresses', () => {
    expect(allowed({ origin: 'http://[fd00::1]:3000', host: '[FD00::1]:3000' })).toBe(true)
    expect(allowed({ origin: 'http://[fd00::1]', host: '[fd00::1]:80' })).toBe(true)
    expect(allowed({ origin: 'http://[fd00::2]:3000', host: '[fd00::1]:3000' })).toBe(false)
  })

  it('lets in the address that a reverse proxy says it was reached on', () => {
    const origin = 'https://karaoke.example'
    const host = '127.0.0.1:3000'
    expect(allowed({ origin, host, 'x-forwarded-host': 'karaoke.example' })).toBe(true)
    expect(allowed({ origin, host, 'x-forwarded-host': 'karaoke.example, inner.lan' })).toBe(true)
    expect(allowed({ origin, host, 'x-forwarded-host': 'other.example' })).toBe(false)
  })

  it('lets in the origin of the public URL', () => {
    const headers = { origin: 'https://karaoke.example', host: '127.0.0.1:3000' }
    expect(allowed(headers, 'https://karaoke.example')).toBe(true)
    expect(allowed(headers, 'https://Karaoke.example:443/party')).toBe(true)
    expect(allowed(headers, 'http://karaoke.example')).toBe(false)
    expect(allowed(headers, 'karaoke.example')).toBe(false)
  })

  it('refuses what is not the origin of a web page', () => {
    for (const origin of ['null', '', 'karaoke.lan:3000', 'not a URL', 'file://', 'chrome-extension://abc']) {
      expect(allowed({ origin, host: 'karaoke.lan:3000' }), origin).toBe(false)
      // A public URL without a protocol has the origin "null", which must not match anything.
      expect(allowed({ origin, host: 'null' }, 'karaoke.lan:3000'), origin).toBe(false)
    }
  })
})
