import Swal from 'sweetalert2'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { confirmAction } from './confirmAction'

vi.mock('sweetalert2', () => ({ default: { fire: vi.fn() } }))

describe('confirmAction', () => {
  beforeEach(() => vi.mocked(Swal.fire).mockReset())

  it('returns true only after an explicit confirmation', async () => {
    vi.mocked(Swal.fire).mockResolvedValue({ isConfirmed: true } as never)
    await expect(confirmAction({ title: 'تأكيد', description: 'الأثر', confirmLabel: 'تنفيذ' })).resolves.toBe(true)
    expect(Swal.fire).toHaveBeenCalledWith(expect.objectContaining({ showCancelButton: true, focusCancel: true }))
  })

  it('returns false when the user cancels', async () => {
    vi.mocked(Swal.fire).mockResolvedValue({ isConfirmed: false } as never)
    await expect(confirmAction({ title: 'تأكيد', description: 'الأثر', confirmLabel: 'تنفيذ' })).resolves.toBe(false)
  })
})
