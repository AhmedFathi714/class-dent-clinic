import { afterEach, describe, expect, it, vi } from 'vitest'
import { financialRecoveryApi } from './financialRecoveryApi'

describe('financial recovery API', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('restores and verifies by opaque envelope id without automatically calling execute', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: [{ id: '4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62', status: 'OPEN' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { envelope: { id: '4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62' }, outcome: { status: 'UNKNOWN' } } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await financialRecoveryApi.list('token')
    await financialRecoveryApi.verify('token', '4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][1]?.method).toBeUndefined()
    expect(fetchMock.mock.calls[1][1]?.method).toBe('POST')
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/execute'))).toBe(false)
  })

  it('creates an immutable server envelope with the caller opaque recovery id and does not execute it', async () => {
    const recoveryId = '4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62'
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, data: { id: recoveryId, status: 'OPEN' } }), { status: 201, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await financialRecoveryApi.create('token', {
      recoveryId,
      resourceType: 'PATIENT',
      resourceId: '82fb6dc6-0058-488f-98ba-1d04175c4884',
      operationType: 'PAYMENT',
      command: { amount: '125.00', idempotencyKey: 'opaque-command-key' },
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/financial-recovery-envelopes')
    expect(options.method).toBe('POST')
    expect(JSON.parse(String(options.body))).toMatchObject({ recoveryId, operationType: 'PAYMENT' })
    expect(String(url)).not.toContain('/execute')
  })

  it('restores a completed lost-response envelope by opaque locator without replaying it', async () => {
    const recoveryId = '4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62'
    const envelope = { id: recoveryId, status: 'COMPLETED' }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: envelope }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(financialRecoveryApi.restore('token', [recoveryId])).resolves.toEqual([envelope])
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      '/api/financial-recovery-envelopes',
      `/api/financial-recovery-envelopes/${recoveryId}`,
    ])
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/execute'))).toBe(false)
  })

  it('drops only an explicitly missing locator while preserving other server recovery evidence', async () => {
    const recoveryId = '4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62'
    const openEnvelope = { id: '6f5c4261-9322-44dd-b57b-a26e48e2d5cc', status: 'OPEN' }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: [openEnvelope] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: false, error: { code: 'FINANCIAL_RECOVERY_NOT_FOUND' } }), { status: 404, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(financialRecoveryApi.restore('token', [recoveryId])).resolves.toEqual([openEnvelope])
  })

  it('fails closed when a locator cannot be checked because the network is unavailable', async () => {
    const recoveryId = '4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62'
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockRejectedValueOnce(new TypeError('synthetic network outage'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(financialRecoveryApi.restore('token', [recoveryId])).rejects.toThrow('synthetic network outage')
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/execute'))).toBe(false)
  })
})
