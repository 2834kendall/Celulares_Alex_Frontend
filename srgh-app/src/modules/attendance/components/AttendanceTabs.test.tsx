import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AttendanceTabs } from './AttendanceTabs'

const push = vi.fn()
const pushState = vi.spyOn(window.history, 'pushState').mockImplementation(() => {})
let searchString = ''

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => '/attendance',
  useSearchParams: () => new URLSearchParams(searchString),
}))

function renderTabs() {
  return render(
    <AttendanceTabs
      diarioContent={<div>Contenido diario</div>}
      resumenContent={<div>Contenido resumen</div>}
    />
  )
}

describe('<AttendanceTabs />', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    searchString = ''
  })

  it('sin parametro "tab" muestra diario como pestana activa por defecto', () => {
    renderTabs()

    expect(screen.getByText('Contenido diario')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Diario/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('muestra el resumen mensual cuando ?tab=resumen', () => {
    searchString = 'tab=resumen'
    renderTabs()

    expect(screen.getByText('Contenido resumen')).toBeInTheDocument()
    expect(screen.queryByText('Contenido diario')).not.toBeInTheDocument()
  })

  it('cae de vuelta a diario si el tab de la url es invalido', () => {
    searchString = 'tab=inexistente'
    renderTabs()

    expect(screen.getByText('Contenido diario')).toBeInTheDocument()
  })

  it('cambiar de pestaña no navega al servidor', async () => {
    renderTabs()

    await userEvent.click(screen.getByRole('tab', { name: /Resumen mensual/ }))

    expect(push).not.toHaveBeenCalled()
  })

  it('al hacer click en resumen mensual agrega el query param a la url', async () => {
    renderTabs()

    await userEvent.click(screen.getByRole('tab', { name: /Resumen mensual/ }))

    expect(pushState).toHaveBeenCalledWith(null, '', '/attendance?tab=resumen')
  })

  it('al volver a diario quita el query param', async () => {
    searchString = 'tab=resumen'
    renderTabs()

    await userEvent.click(screen.getByRole('tab', { name: /Diario/ }))

    expect(pushState).toHaveBeenCalledWith(null, '', '/attendance')
  })

  it('preserva otros parametros de la url al cambiar de tab', async () => {
    searchString = 'date=2026-07-20'
    renderTabs()

    await userEvent.click(screen.getByRole('tab', { name: /Resumen mensual/ }))

    expect(pushState).toHaveBeenCalledWith(null, '', '/attendance?date=2026-07-20&tab=resumen')
  })

  it('sin contenido de justificar no muestra esa pestaña', () => {
    renderTabs()

    expect(screen.queryByRole('tab', { name: /Por justificar/ })).not.toBeInTheDocument()
  })

  it('muestra la pestaña Por justificar con los pendientes', () => {
    searchString = 'tab=justificar'
    render(
      <AttendanceTabs
        diarioContent={<div>Contenido diario</div>}
        resumenContent={<div>Contenido resumen</div>}
        justificarContent={<div>Contenido justificar</div>}
        pendingCount={4}
      />
    )

    // El nombre accesible junta el texto corto (celular) y el largo.
    expect(screen.getByRole('tab', { name: /Por justificar \(4\)/ })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    expect(screen.getByText('Contenido justificar')).toBeInTheDocument()
  })
})
