import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { updateFormatoHora } from '@/modules/settings/actions/updateFormatoHora'
import { FormatoHoraForm } from './FormatoHoraForm'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/modules/settings/actions/updateFormatoHora', () => ({
  updateFormatoHora: vi.fn(),
}))

describe('FormatoHoraForm', () => {
  beforeEach(() => vi.clearAllMocks())

  it('uses native radios with the current format checked', () => {
    render(<FormatoHoraForm formatoActual="24h" />)
    expect(screen.getByRole('radio', { name: /24 horas/ })).toBeChecked()
    expect(screen.getByRole('radio', { name: /12 horas/ })).not.toBeChecked()
  })

  it('moves the selection with the arrow keys and saves it', async () => {
    vi.mocked(updateFormatoHora).mockResolvedValue({ ok: true } as never)
    const user = userEvent.setup()
    render(<FormatoHoraForm formatoActual="24h" />)

    screen.getByRole('radio', { name: /24 horas/ }).focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('radio', { name: /12 horas/ })).toBeChecked()

    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await waitFor(() => expect(updateFormatoHora).toHaveBeenCalledWith('12h'))
  })
})
