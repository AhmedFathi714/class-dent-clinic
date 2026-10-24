import { afterEach, describe, expect, it, vi } from 'vitest'
import { authApi } from './authApi'

describe('authApi refresh', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shares one rotating refresh request across concurrent callers', async () => {
    const payload = { success: true, data: { accessToken: 'access-fixture' } }
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const [first, second] = await Promise.all([authApi.refresh(), authApi.refresh()])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(first).toEqual(payload.data)
    expect(second).toEqual(payload.data)
  })
})
