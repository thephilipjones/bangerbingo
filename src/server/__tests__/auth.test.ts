import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { Hono } from 'hono'
import { initDb, upsertHost } from '../db.ts'

// Must set env vars before importing config/auth
vi.stubEnv('SPOTIFY_CLIENT_ID', 'test_client_id')
vi.stubEnv('SPOTIFY_CLIENT_SECRET', 'test_secret')
vi.stubEnv('SPOTIFY_REDIRECT_URI', 'http://127.0.0.1:3000/auth/callback')
vi.stubEnv('SESSION_SECRET', 'test_session_secret')
vi.stubEnv('PORT', '3000')
vi.stubEnv('NODE_ENV', 'test')

const { authRouter, requireAuth, signUserId } = await import('../auth.ts')
const { authEvents, refreshWithRetry, isHostDegraded, clearDegradedState } = await import('../refresh.ts')

describe('PKCE OAuth routes', () => {
  beforeEach(() => {
    initDb(':memory:')
  })

  describe('GET /auth/login', () => {
    it('redirects to Spotify authorize URL', async () => {
      const app = new Hono()
      app.route('/auth', authRouter)

      const res = await app.request('/auth/login')
      expect(res.status).toBe(302)

      const location = res.headers.get('location') ?? ''
      expect(location).toContain('https://accounts.spotify.com/authorize')
      expect(location).toContain('client_id=test_client_id')
      expect(location).toContain('code_challenge_method=S256')
      expect(location).toContain('response_type=code')
      expect(location).toContain('scope=')
      expect(location).toContain('code_challenge=')
    })

    it('sets pkce_verifier httpOnly cookie', async () => {
      const app = new Hono()
      app.route('/auth', authRouter)

      const res = await app.request('/auth/login')
      const setCookieHeader = res.headers.get('set-cookie') ?? ''
      expect(setCookieHeader).toContain('pkce_verifier=')
      expect(setCookieHeader).toContain('HttpOnly')
    })

    it('redirect URI uses 127.0.0.1 not localhost (AC 6)', async () => {
      const app = new Hono()
      app.route('/auth', authRouter)

      const res = await app.request('/auth/login')
      const location = res.headers.get('location') ?? ''
      // The redirect_uri param must not contain localhost
      const url = new URL(location)
      const redirectUri = url.searchParams.get('redirect_uri') ?? ''
      expect(redirectUri).toContain('127.0.0.1')
      expect(redirectUri).not.toContain('localhost')
    })
  })

  describe('GET /auth/callback', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('redirects to /login?error=spotify_denied when Spotify returns error', async () => {
      const app = new Hono()
      app.route('/auth', authRouter)

      const res = await app.request('/auth/callback?error=access_denied')
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/login?error=spotify_denied')
    })

    it('redirects to /login?error=missing_verifier when no pkce_verifier cookie', async () => {
      const app = new Hono()
      app.route('/auth', authRouter)

      const res = await app.request('/auth/callback?code=authcode123')
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/login?error=missing_verifier')
    })

    it('on successful exchange: upserts host, sets session cookie, redirects to /host', async () => {
      const app = new Hono()
      app.route('/auth', authRouter)

      // Mock fetch for token exchange and /me
      global.fetch = vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            access_token: 'acc_tok',
            refresh_token: 'ref_tok',
            expires_in: 3600,
          }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            id: 'spotify_user_1',
            display_name: 'DJ Philip',
            email: 'philip@example.com',
          }),
        } as Response)

      const res = await app.request('/auth/callback?code=authcode', {
        headers: {
          Cookie: 'pkce_verifier=test_verifier_value',
        },
      })

      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/host')

      const setCookieHeader = res.headers.get('set-cookie') ?? ''
      expect(setCookieHeader).toContain(`session=${signUserId('spotify_user_1')}`)
      expect(setCookieHeader).toContain('HttpOnly')

      // Host should be persisted in DB
      const { getHostById } = await import('../db.ts')
      const host = getHostById('spotify_user_1')
      expect(host).toBeDefined()
      expect(host!.display_name).toBe('DJ Philip')
      expect(host!.access_token).toBe('acc_tok')
    })
  })
})

describe('Popup reauth (Story 5-6)', () => {
  beforeEach(() => {
    initDb(':memory:')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('GET /auth/login?popup=1 sets pkce_popup cookie', async () => {
    const app = new Hono()
    app.route('/auth', authRouter)

    const res = await app.request('/auth/login?popup=1')
    expect(res.status).toBe(302)

    const setCookieHeader = res.headers.get('set-cookie') ?? ''
    expect(setCookieHeader).toContain('pkce_popup=1')
    expect(setCookieHeader).toContain('HttpOnly')
  })

  it('GET /auth/login (no popup) does NOT set pkce_popup cookie', async () => {
    const app = new Hono()
    app.route('/auth', authRouter)

    const res = await app.request('/auth/login')
    expect(res.status).toBe(302)

    const setCookieHeader = res.headers.get('set-cookie') ?? ''
    expect(setCookieHeader).not.toContain('pkce_popup=1')
  })

  it('GET /auth/login (no popup) expires a leftover pkce_popup cookie', async () => {
    const app = new Hono()
    app.route('/auth', authRouter)

    // No Cookie header: the cookie is scoped to /auth/callback, so /auth/login never receives it
    const res = await app.request('/auth/login')

    const popupCookie = res.headers.getSetCookie().find((c) => c.startsWith('pkce_popup='))
    expect(popupCookie).toBeDefined()
    expect(popupCookie).toContain('pkce_popup=;')
    expect(popupCookie).toContain('Max-Age=0')
    expect(popupCookie).toContain('Path=/auth/callback')
  })

  it('GET /auth/callback in popup mode: emits auth:restored, returns close-popup HTML', async () => {
    const app = new Hono()
    app.route('/auth', authRouter)

    global.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'acc_tok',
          refresh_token: 'ref_tok',
          expires_in: 3600,
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'spotify_popup_user',
          display_name: 'Popup User',
          email: 'popup@example.com',
        }),
      } as Response)

    const restoredSpy = vi.fn()
    authEvents.once('restored', restoredSpy)

    const res = await app.request('/auth/callback?code=authcode', {
      headers: {
        Cookie: 'pkce_verifier=test_verifier; pkce_popup=1',
      },
    })

    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).toContain('window.close()')
    expect(restoredSpy).toHaveBeenCalledWith('spotify_popup_user')
  })

  it('GET /auth/callback in normal mode still redirects to /host', async () => {
    const app = new Hono()
    app.route('/auth', authRouter)

    global.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'acc_tok2',
          refresh_token: 'ref_tok2',
          expires_in: 3600,
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'spotify_normal_user',
          display_name: 'Normal User',
          email: 'normal@example.com',
        }),
      } as Response)

    const res = await app.request('/auth/callback?code=authcode', {
      headers: {
        Cookie: 'pkce_verifier=test_verifier',
      },
    })

    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/host')
  })
})

describe('POST /auth/logout', () => {
  beforeEach(() => {
    initDb(':memory:')
  })

  it('clears session cookie and returns 204', async () => {
    const app = new Hono()
    app.route('/auth', authRouter)
    upsertHost({
      user_id: 'u1',
      display_name: 'U1',
      email: '',
      access_token: 'tok',
      refresh_token: 'ref',
      token_expires_at: Date.now() + 60_000,
    })
    const res = await app.request('/auth/logout', {
      method: 'POST',
      headers: { Cookie: `session=${signUserId('u1')}` },
    })
    expect(res.status).toBe(204)
    const setCookie = res.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('session=')
    expect(setCookie).toMatch(/Max-Age=0|expires=.*1970/i)
  })

  it('clears Spotify tokens for authenticated host on logout', async () => {
    const { getHostById, upsertHost: seedHost } = await import('../db.ts')
    const app = new Hono()
    app.route('/auth', authRouter)
    seedHost({
      user_id: 'u1',
      access_token: 'tok',
      refresh_token: 'ref',
      token_expires_at: Date.now() + 60_000,
      display_name: 'Philip',
      email: '',
    })
    await app.request('/auth/logout', {
      method: 'POST',
      headers: { Cookie: `session=${signUserId('u1')}` },
    })
    const host = getHostById('u1')
    expect(host?.access_token).toBe('')
    expect(host?.refresh_token).toBe('')
  })

  it('returns 204 even with no session cookie (graceful)', async () => {
    const app = new Hono()
    app.route('/auth', authRouter)
    const res = await app.request('/auth/logout', { method: 'POST' })
    expect(res.status).toBe(204)
  })
})

describe('requireAuth middleware', () => {
  beforeEach(() => {
    initDb(':memory:')
  })

  it('returns 401 when no session cookie', async () => {
    const app = new Hono()
    app.get('/protected', requireAuth, (ctx) => ctx.json({ ok: true }))

    const res = await app.request('/protected')
    expect(res.status).toBe(401)
  })

  it('returns 401 when session cookie references unknown user', async () => {
    const app = new Hono()
    app.get('/protected', requireAuth, (ctx) => ctx.json({ ok: true }))

    const res = await app.request('/protected', {
      headers: { Cookie: `session=${signUserId('unknown_user')}` },
    })
    expect(res.status).toBe(401)
  })

  it('returns 401 when session cookie has invalid signature', async () => {
    const app = new Hono()
    app.get('/protected', requireAuth, (ctx) => ctx.json({ ok: true }))

    const res = await app.request('/protected', {
      headers: { Cookie: 'session=real_user.badsignature' },
    })
    expect(res.status).toBe(401)
  })

  it('returns 401 when session cookie is unsigned (raw user ID)', async () => {
    const app = new Hono()
    app.get('/protected', requireAuth, (ctx) => ctx.json({ ok: true }))

    const res = await app.request('/protected', {
      headers: { Cookie: 'session=real_user' },
    })
    expect(res.status).toBe(401)
  })

  it('returns 401 when session signature contains non-hex characters', async () => {
    const app = new Hono()
    app.get('/protected', requireAuth, (ctx) => ctx.json({ ok: true }))

    // 64-char sig with non-hex chars — previously crashed timingSafeEqual
    const res = await app.request('/protected', {
      headers: { Cookie: `session=real_user.${'z'.repeat(64)}` },
    })
    expect(res.status).toBe(401)
  })

  it('passes through and attaches host when valid session', async () => {
    upsertHost({
      user_id: 'real_user',
      display_name: 'Real User',
      email: 'real@example.com',
      access_token: 'tok',
      refresh_token: 'ref',
      token_expires_at: Date.now() + 3600_000,
    })

    const app = new Hono<{ Variables: { host: { user_id: string; display_name: string } } }>()
    app.get('/protected', requireAuth, (ctx) => ctx.json(ctx.var.host))

    const res = await app.request('/protected', {
      headers: { Cookie: `session=${signUserId('real_user')}` },
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.user_id).toBe('real_user')
    expect(body.display_name).toBe('Real User')
  })
})

describe('GET /auth/token', () => {
  beforeEach(() => {
    initDb(':memory:')
  })

  it('200 — returns accessToken for authenticated host', async () => {
    upsertHost({
      user_id: 'tok_user',
      display_name: 'Token User',
      email: 'tok@example.com',
      access_token: 'my_access_token',
      refresh_token: 'ref',
      token_expires_at: Date.now() + 3600_000,
    })

    const app = new Hono()
    app.route('/auth', authRouter)

    const res = await app.request('/auth/token', {
      headers: { Cookie: `session=${signUserId('tok_user')}` },
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({ accessToken: 'my_access_token' })
  })

  it('401 — returns 401 without session cookie', async () => {
    const app = new Hono()
    app.route('/auth', authRouter)

    const res = await app.request('/auth/token')
    expect(res.status).toBe(401)
  })
})

describe('/api/me endpoint', () => {
  beforeEach(() => {
    initDb(':memory:')
  })

  it('returns 401 without session', async () => {
    const { app } = await import('../index.ts')
    const res = await app.request('/api/me')
    expect(res.status).toBe(401)
  })

  it('returns user_id and display_name with valid session', async () => {
    upsertHost({
      user_id: 'me_user',
      display_name: 'Me User',
      email: 'me@example.com',
      access_token: 'tok',
      refresh_token: 'ref',
      token_expires_at: Date.now() + 3600_000,
    })

    const { app } = await import('../index.ts')
    const res = await app.request('/api/me', {
      headers: { Cookie: `session=${signUserId('me_user')}` },
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({ user_id: 'me_user', display_name: 'Me User' })
  })
})

describe('callback and the degraded (signed out) state', () => {
  const USER = 'relogin_user'
  const restoredSpy = vi.fn()

  beforeEach(() => {
    initDb(':memory:')
    clearDegradedState(USER)
    restoredSpy.mockClear()
    authEvents.on('restored', restoredSpy)
  })

  afterEach(() => {
    authEvents.off('restored', restoredSpy)
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  async function degradeHost() {
    upsertHost({
      user_id: USER,
      display_name: 'U',
      email: '',
      access_token: 'tok',
      refresh_token: 'ref',
      token_expires_at: Date.now() + 60_000,
    })
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 400 } as Response)
    vi.useFakeTimers()
    const promise = refreshWithRetry(USER)
    await vi.advanceTimersByTimeAsync(7_000)
    await promise
    vi.useRealTimers()
    expect(isHostDegraded(USER)).toBe(true)
  }

  function login(cookie: string) {
    global.fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ id: USER, display_name: 'U' }))
    const app = new Hono().route('/auth', authRouter)
    return app.request('/auth/callback?code=c', { headers: { Cookie: cookie } })
  }

  it('full-page login of a degraded host clears the state and emits restored', async () => {
    await degradeHost()
    const res = await login('pkce_verifier=v')
    expect(res.headers.get('location')).toBe('/host')
    expect(isHostDegraded(USER)).toBe(false)
    expect(restoredSpy).toHaveBeenCalledExactlyOnceWith(USER)
  })

  it('full-page login of a healthy host does not emit restored', async () => {
    const res = await login('pkce_verifier=v')
    expect(res.headers.get('location')).toBe('/host')
    expect(restoredSpy).not.toHaveBeenCalled()
  })

  it('popup login of a healthy host still emits restored', async () => {
    await login('pkce_verifier=v; pkce_popup=1')
    expect(restoredSpy).toHaveBeenCalledExactlyOnceWith(USER)
  })
})

describe('GET /auth/callback when Spotify is unreachable', () => {
  beforeEach(() => {
    initDb(':memory:')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function callback() {
    const app = new Hono().route('/auth', authRouter)
    return app.request('/auth/callback?code=c', { headers: { Cookie: 'pkce_verifier=v' } })
  }

  it('token exchange failing redirects to token_exchange_failed', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed'))
    const res = await callback()
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/login?error=token_exchange_failed')
  })

  it('profile fetch timing out redirects to me_fetch_failed', async () => {
    global.fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }))
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'))
    const res = await callback()
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/login?error=me_fetch_failed')
  })
})

describe('GET /auth/token expiry', () => {
  const USER = 'expiry_user'

  beforeEach(() => {
    initDb(':memory:')
    clearDegradedState(USER)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  function seed(access_token: string, token_expires_at: number) {
    upsertHost({ user_id: USER, display_name: 'U', email: '', access_token, refresh_token: 'ref', token_expires_at })
  }

  function getToken() {
    const app = new Hono().route('/auth', authRouter)
    return app.request('/auth/token', { headers: { Cookie: `session=${signUserId(USER)}` } })
  }

  it('returns a still-valid token without contacting Spotify', async () => {
    seed('valid', Date.now() + 3600_000)
    global.fetch = vi.fn()
    const res = await getToken()
    expect(await res.json()).toEqual({ accessToken: 'valid' })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('refreshes an expired token and returns the new one', async () => {
    seed('dead', Date.now() - 1000)
    global.fetch = vi.fn().mockResolvedValue(Response.json({ access_token: 'new', expires_in: 3600 }))
    const res = await getToken()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ accessToken: 'new' })
  })

  it('503 when the refresh fails', async () => {
    seed('dead', Date.now() - 1000)
    global.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    const pending = getToken()
    await vi.advanceTimersByTimeAsync(7_000)
    const res = await pending
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'Could not refresh the Spotify session' })
  })

  it('403 when Spotify is not connected', async () => {
    seed('', 0)
    const res = await getToken()
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Spotify not connected' })
  })
})
