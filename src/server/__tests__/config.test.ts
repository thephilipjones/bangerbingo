import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Baseline env every import of config.ts needs to get past the unconditional
// required() calls, so each test isolates the one variable it is about.
function stubBaseEnv() {
  vi.stubEnv('SPOTIFY_CLIENT_ID', 'test_client_id')
  vi.stubEnv('SPOTIFY_CLIENT_SECRET', 'test_secret')
  vi.stubEnv('SPOTIFY_REDIRECT_URI', 'http://127.0.0.1:3000/auth/callback')
  vi.stubEnv('SESSION_SECRET', 'test_session_secret')
}

beforeEach(() => {
  vi.resetModules()
  stubBaseEnv()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('requiredInProduction', () => {
  it('returns the value when set, in any environment', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('WS_ALLOWED_ORIGINS', 'https://bangerbingo.net')
    const { config } = await import('../config.ts')
    expect(config.wsAllowedOrigins).toBe('https://bangerbingo.net')
  })

  it('falls back to empty outside production so local dev needs no config', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('WS_ALLOWED_ORIGINS', '')
    const { config } = await import('../config.ts')
    expect(config.wsAllowedOrigins).toBe('')
  })

  it('names the variable and the consequence in the thrown message', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    // Satisfy the module's own guard so the import itself succeeds — this test
    // is about the helper's message, not config's use of it.
    vi.stubEnv('WS_ALLOWED_ORIGINS', 'https://bangerbingo.net')
    const { requiredInProduction } = await import('../config.ts')
    expect(() => requiredInProduction('SOME_VAR', 'nothing works without it'))
      .toThrow(/SOME_VAR — nothing works without it/)
  })
})

describe('WS_ALLOWED_ORIGINS boot guard', () => {
  // Regression guard: staging served HTTP happily for six days with a healthy
  // healthcheck while rejecting every WS upgrade, because an unset value only
  // produced a console warning. Boot must fail instead.
  it('refuses to boot in production when unset', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('WS_ALLOWED_ORIGINS', '')
    await expect(import('../config.ts')).rejects.toThrow(/WS_ALLOWED_ORIGINS/)
  })

  it('boots in production when set', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('WS_ALLOWED_ORIGINS', 'https://pre.bangerbingo.net')
    const { config } = await import('../config.ts')
    expect(config.isProduction).toBe(true)
    expect(config.wsAllowedOrigins).toBe('https://pre.bangerbingo.net')
  })

  it('does not block a non-production boot when unset', async () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('WS_ALLOWED_ORIGINS', '')
    const { config } = await import('../config.ts')
    expect(config.isProduction).toBe(false)
  })
})
