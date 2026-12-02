import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PlazoAnulacionForm } from './PlazoAnulacionForm'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/modules/settings/actions/updateHorasAnularPago', () => ({
  updateHorasAnularPago: vi.fn(),
}))

describe('PlazoAnulacionForm', () => {
  it('links the range hint to the field and adds the error only when invalid', async () => {
    const user = userEvent.setup()
    render(<PlazoAnulacionForm horasActuales={48} />)
    const input = screen.getByLabelText('Horas para anular')

    expect(input).toHaveAttribute('aria-describedby', 'horas-anular-pago-ayuda')

    await user.clear(input)
    expect(input).toHaveAttribute(
      'aria-describedby',
      'horas-anular-pago-ayuda horas-anular-pago-error'
    )

    await user.type(input, '72')
    expect(input).toHaveAttribute('aria-describedby', 'horas-anular-pago-ayuda')
  })
})
