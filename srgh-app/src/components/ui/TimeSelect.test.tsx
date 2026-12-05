import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TimeSelect, toHour12, toHour24 } from './TimeSelect'
import { FormatoHoraProvider } from '@/lib/time/FormatoHoraContext'
import type { FormatoHora } from '@/lib/time/formatoHora'
import { chooseSelectMenuOption } from '@/test/selectMenu'

function renderTimeSelect(value: string, formato: FormatoHora, onChange = vi.fn()) {
  render(
    <FormatoHoraProvider formato={formato}>
      <TimeSelect label="Entrada" value={value} onChange={onChange} />
    </FormatoHoraProvider>
  )
  return onChange
}

describe('conversiones 12h ↔ 24h', () => {
  it('toHour12: medianoche es 12 y la tarde resta 12', () => {
    expect(toHour12(0)).toBe(12)
    expect(toHour12(9)).toBe(9)
    expect(toHour12(12)).toBe(12)
    expect(toHour12(21)).toBe(9)
  })

  it('toHour24: 12 a. m. es medianoche y 12 p. m. mediodia', () => {
    expect(toHour24(12, 'AM')).toBe(0)
    expect(toHour24(9, 'AM')).toBe(9)
    expect(toHour24(12, 'PM')).toBe(12)
    expect(toHour24(9, 'PM')).toBe(21)
  })
})

describe('<TimeSelect /> en 24h', () => {
  it('muestra la hora de 00 a 23 y no ofrece a. m./p. m.', () => {
    renderTimeSelect('13:05', '24h')
    expect(screen.getByLabelText('Entrada: hora')).toHaveValue('13')
    expect(screen.getByLabelText('Entrada: minutos')).toHaveValue('05')
    expect(screen.queryByLabelText('Entrada: a. m. o p. m.')).not.toBeInTheDocument()
  })

  it('funciona fuera del proveedor (default 24h)', () => {
    render(<TimeSelect label="Entrada" value="08:00" onChange={vi.fn()} />)
    expect(screen.getByLabelText('Entrada: hora')).toHaveValue('08')
    expect(screen.queryByLabelText('Entrada: a. m. o p. m.')).not.toBeInTheDocument()
  })

  it('cambiar la hora conserva los minutos', async () => {
    const user = userEvent.setup()
    const onChange = renderTimeSelect('09:15', '24h')
    await chooseSelectMenuOption(user, 'Entrada: hora', '17')
    expect(onChange).toHaveBeenCalledWith('17:15')
  })

  it('cambiar los minutos conserva la hora (precision de minuto)', async () => {
    const user = userEvent.setup()
    const onChange = renderTimeSelect('09:15', '24h')
    await chooseSelectMenuOption(user, 'Entrada: minutos', '07')
    expect(onChange).toHaveBeenCalledWith('09:07')
  })

  it('se puede escribir los minutos a mano', async () => {
    const user = userEvent.setup()
    const onChange = renderTimeSelect('09:15', '24h')
    await user.click(screen.getByLabelText('Entrada: minutos'))
    await user.keyboard('42')
    expect(onChange).toHaveBeenLastCalledWith('09:42')
  })

  it('escribir la hora completa pasa solo a los minutos: "7" y luego "45"', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('7')
    expect(screen.getByLabelText('Entrada: minutos')).toHaveFocus()
    await user.keyboard('45')
    expect(onChange).toHaveBeenLastCalledWith('07:45')
  })

  it('"1" espera el segundo digito para llegar a 17', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('17')
    expect(onChange).toHaveBeenLastCalledWith('17:15')
    expect(screen.getByLabelText('Entrada: minutos')).toHaveFocus()
  })

  it('un numero fuera de rango no se emite y al salir vuelve el ultimo valido', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('2')
    onChange.mockClear()
    // "25" no existe: no se emite, y queda el 02 que ya era valido.
    await user.keyboard('5')
    expect(onChange).not.toHaveBeenCalled()
    await user.tab()
    expect(screen.getByLabelText('Entrada: hora')).toHaveValue('02')
  })

  it('las flechas suben y bajan de a uno, dando la vuelta', async () => {
    const user = userEvent.setup()
    const onChange = renderTimeSelect('09:59', '24h')
    await user.click(screen.getByLabelText('Entrada: minutos'))
    await user.keyboard('{Escape}{ArrowUp}')
    expect(onChange).toHaveBeenLastCalledWith('09:00')
  })
})

function renderControlled(initial: string, formato: FormatoHora) {
  const onChange = vi.fn()
  function Harness() {
    const [value, setValue] = useState(initial)
    return (
      <TimeSelect
        label="Entrada"
        value={value}
        onChange={(v) => {
          onChange(v)
          setValue(v)
        }}
      />
    )
  }
  render(
    <FormatoHoraProvider formato={formato}>
      <Harness />
    </FormatoHoraProvider>
  )
  return onChange
}

describe('<TimeSelect /> escribiendo sin seleccion', () => {
  it('con el cursor al final de "15" (sin seleccion), escribir reemplaza en vez de bloquearse', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    const minutos = screen.getByLabelText('Entrada: minutos')
    await user.click(minutos)
    // Como un segundo clic en un campo que ya tiene el foco: cursor sin seleccion.
    ;(minutos as HTMLInputElement).setSelectionRange(2, 2)
    await user.keyboard('42')
    expect(onChange).toHaveBeenLastCalledWith('09:42')
  })

  it('reescribir el mismo digito igual pasa a los minutos ("2" sobre 2 p. m.)', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('14:15', '12h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('2')
    expect(screen.getByLabelText('Entrada: minutos')).toHaveFocus()
    await user.keyboard('45')
    expect(onChange).toHaveBeenLastCalledWith('14:45')
  })

  it('Enter no envia el formulario ni elige una opcion vieja de la lista', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault())
    const onChange = vi.fn()
    render(
      <form onSubmit={onSubmit}>
        <TimeSelect label="Entrada" value="09:15" onChange={onChange} />
      </form>
    )
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('2{Enter}')
    expect(onSubmit).not.toHaveBeenCalled()
    // "2" quedo en 02 y Enter no lo piso con la opcion resaltada (09).
    expect(onChange).toHaveBeenLastCalledWith('02:15')
  })
})

describe('<TimeSelect /> minutos en 24h', () => {
  it('"7" deja 07 a la vista y el siguiente digito empieza de nuevo ("30", no "73")', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    const minutos = screen.getByLabelText('Entrada: minutos')
    await user.click(minutos)
    await user.keyboard('7')
    expect(onChange).toHaveBeenLastCalledWith('09:07')
    expect(minutos).toHaveValue('07')
    await user.keyboard('30')
    expect(onChange).toHaveBeenLastCalledWith('09:30')
    expect(minutos).toHaveValue('30')
  })

  it('un numero imposible no queda a la vista: se ve el valor que se guardaria', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    const hora = screen.getByLabelText('Entrada: hora')
    await user.click(hora)
    await user.keyboard('2')
    await user.keyboard('5')
    expect(onChange).toHaveBeenLastCalledWith('02:15')
    expect(hora).toHaveValue('02')
  })

  it('pegar "99" en los minutos no lo muestra ni lo guarda', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    const minutos = screen.getByLabelText('Entrada: minutos')
    await user.click(minutos)
    await user.keyboard('{Escape}')
    await user.paste('99')
    expect(onChange).not.toHaveBeenCalled()
    expect(minutos).toHaveValue('15')
  })

  it('la lista anuncia la opcion resaltada', async () => {
    const user = userEvent.setup()
    renderControlled('09:15', '24h')
    const minutos = screen.getByLabelText('Entrada: minutos')
    await user.click(minutos)
    const activa = minutos.getAttribute('aria-activedescendant')
    expect(activa).toBeTruthy()
    expect(document.getElementById(activa!)).toHaveTextContent('15')
  })
})

describe('<TimeSelect /> borrar, pegar y teclado del celular', () => {
  it('Backspace con el cursor al final no guarda un minuto a medias', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    const minutos = screen.getByLabelText('Entrada: minutos') as HTMLInputElement
    await user.click(minutos)
    await user.keyboard('{Escape}')
    minutos.setSelectionRange(2, 2)
    await user.keyboard('{Backspace}')
    expect(onChange).not.toHaveBeenCalled()
    await user.keyboard('42')
    expect(onChange).toHaveBeenLastCalledWith('09:42')
  })

  it('Backspace y salir deja el valor que tenia', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    const minutos = screen.getByLabelText('Entrada: minutos')
    await user.click(minutos)
    await user.keyboard('{Escape}{Backspace}')
    await user.tab()
    expect(onChange).not.toHaveBeenCalled()
    expect(minutos).toHaveValue('15')
  })

  it('pegar sin seleccion reemplaza el numero', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    const hora = screen.getByLabelText('Entrada: hora') as HTMLInputElement
    await user.click(hora)
    await user.keyboard('{Escape}')
    hora.setSelectionRange(2, 2)
    await user.paste('14')
    expect(onChange).toHaveBeenLastCalledWith('14:15')
  })

  it('los digitos del teclado del celular (solo beforeinput) tambien entran', () => {
    const onChange = renderControlled('09:15', '24h')
    const minutos = screen.getByLabelText('Entrada: minutos')
    minutos.focus()
    for (const data of ['4', '2']) {
      act(() => {
        minutos.dispatchEvent(
          new InputEvent('beforeinput', {
            inputType: 'insertText',
            data,
            bubbles: true,
            cancelable: true,
          })
        )
      })
    }
    expect(onChange).toHaveBeenLastCalledWith('09:42')
  })

  it('"1", "a" y "2" en 12h queda en las 2, no en las 12', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('14:15', '12h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('{Escape}1a2')
    expect(onChange).toHaveBeenLastCalledWith('02:15')
  })

  it('con la lista del a. m./p. m. abierta, "a" y Enter quedan en a. m.', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('14:15', '12h')
    const meridiem = screen.getByLabelText('Entrada: a. m. o p. m.')
    meridiem.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    await user.keyboard('a{Enter}')
    expect(onChange).toHaveBeenLastCalledWith('02:15')
  })

  it('pasar a otro campo cierra la lista', async () => {
    const user = userEvent.setup()
    renderControlled('09:15', '24h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    await user.tab()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })
})

describe('<TimeSelect /> deshabilitado', () => {
  it('"a"/"p" no cambian nada si el campo esta deshabilitado', async () => {
    const onChange = vi.fn()
    render(
      <FormatoHoraProvider formato="12h">
        <TimeSelect label="Entrada" value="14:15" onChange={onChange} disabled />
      </FormatoHoraProvider>
    )
    const meridiem = screen.getByLabelText('Entrada: a. m. o p. m.')
    meridiem.focus()
    await userEvent.keyboard('a')
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('<TimeSelect /> otras teclas', () => {
  it('una letra no borra el numero del campo', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('14:15', '12h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('{Escape}xm')
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Entrada: hora')).toHaveValue('2')
  })

  it('un espacio tampoco', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('14:15', '24h')
    await user.click(screen.getByLabelText('Entrada: minutos'))
    await user.keyboard('{Escape} ')
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Entrada: minutos')).toHaveValue('15')
  })

  it('pegar un numero lo toma', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('14:15', '24h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('{Escape}')
    await user.paste('07')
    expect(onChange).toHaveBeenLastCalledWith('07:15')
  })
})

describe('<TimeSelect /> en 12h, escribiendo', () => {
  it('"5" en la tarde queda en 5 p. m.', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('13:15', '12h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('5')
    expect(onChange).toHaveBeenLastCalledWith('17:15')
  })

  it('"0" no es una hora de 12h: espera el segundo digito', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('13:15', '12h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('0')
    expect(onChange).not.toHaveBeenCalled()
    await user.keyboard('8')
    expect(onChange).toHaveBeenLastCalledWith('20:15')
  })
})

describe('<TimeSelect /> en 12h, a. m./p. m. con el teclado', () => {
  it('"11" sobre 12 p. m. y luego "a" deja las 11 de la manana', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('12:00', '12h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('11a')
    expect(onChange).toHaveBeenLastCalledWith('11:00')
  })

  it('"p" desde los minutos pasa a la tarde', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '12h')
    await user.click(screen.getByLabelText('Entrada: minutos'))
    await user.keyboard('p')
    expect(onChange).toHaveBeenLastCalledWith('21:15')
  })

  it('completar los minutos lleva el foco al a. m./p. m., y "a" lo cambia', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('12:00', '12h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('1130')
    const meridiem = screen.getByLabelText('Entrada: a. m. o p. m.')
    expect(meridiem).toHaveFocus()
    expect(onChange).toHaveBeenLastCalledWith('23:30')
    await user.keyboard('a')
    expect(onChange).toHaveBeenLastCalledWith('11:30')
    expect(meridiem).toHaveTextContent('a. m.')
    // La letra no abre la lista: ya quedo elegido.
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('"A" mayuscula tambien sirve', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('14:15', '12h')
    await user.click(screen.getByLabelText('Entrada: minutos'))
    await user.keyboard('{Shift>}A{/Shift}')
    expect(onChange).toHaveBeenLastCalledWith('02:15')
  })

  it('"a" sobre las 12 p. m. es medianoche', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('12:30', '12h')
    await user.click(screen.getByLabelText('Entrada: minutos'))
    await user.keyboard('a')
    expect(onChange).toHaveBeenLastCalledWith('00:30')
  })

  it('"a" con la lista de horas abierta la cierra, sin dejar una opcion para Enter', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('14:15', '12h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    await user.keyboard('a')
    expect(onChange).toHaveBeenLastCalledWith('02:15')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('la letra del mismo a. m./p. m. no emite nada', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '12h')
    await user.click(screen.getByLabelText('Entrada: minutos'))
    await user.keyboard('a')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('Ctrl+A sigue siendo seleccionar todo, no a. m.', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('14:15', '12h')
    await user.click(screen.getByLabelText('Entrada: minutos'))
    await user.keyboard('{Control>}a{/Control}')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('el a. m./p. m. se sigue eligiendo con flechas y Enter', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '12h')
    screen.getByLabelText('Entrada: a. m. o p. m.').focus()
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(onChange).toHaveBeenLastCalledWith('21:15')
  })

  it('en 24h las letras no hacen nada', async () => {
    const user = userEvent.setup()
    const onChange = renderControlled('09:15', '24h')
    await user.click(screen.getByLabelText('Entrada: hora'))
    await user.keyboard('p')
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('<TimeSelect /> en 12h', () => {
  it('muestra la hora de 1 a 12 con a. m. antes del mediodia', () => {
    renderTimeSelect('09:15', '12h')
    expect(screen.getByLabelText('Entrada: hora')).toHaveValue('9')
    expect(screen.getByLabelText('Entrada: a. m. o p. m.')).toHaveTextContent('a. m.')
  })

  it('muestra p. m. del mediodia en adelante', () => {
    renderTimeSelect('13:15', '12h')
    expect(screen.getByLabelText('Entrada: hora')).toHaveValue('1')
    expect(screen.getByLabelText('Entrada: a. m. o p. m.')).toHaveTextContent('p. m.')
  })

  it('medianoche se muestra como 12 a. m.', () => {
    renderTimeSelect('00:30', '12h')
    expect(screen.getByLabelText('Entrada: hora')).toHaveValue('12')
    expect(screen.getByLabelText('Entrada: a. m. o p. m.')).toHaveTextContent('a. m.')
  })

  it('elegir una hora en p. m. devuelve 24h', async () => {
    const user = userEvent.setup()
    const onChange = renderTimeSelect('13:15', '12h')
    await chooseSelectMenuOption(user, 'Entrada: hora', '5')
    expect(onChange).toHaveBeenCalledWith('17:15')
  })

  it('convierte a 24h al cambiar a p. m.', async () => {
    const user = userEvent.setup()
    const onChange = renderTimeSelect('09:15', '12h')
    await chooseSelectMenuOption(user, 'Entrada: a. m. o p. m.', 'p. m.')
    expect(onChange).toHaveBeenCalledWith('21:15')
  })

  it('convierte a 24h al cambiar a a. m.', async () => {
    const user = userEvent.setup()
    const onChange = renderTimeSelect('13:15', '12h')
    await chooseSelectMenuOption(user, 'Entrada: a. m. o p. m.', 'a. m.')
    expect(onChange).toHaveBeenCalledWith('01:15')
  })

  it('el mediodia (12:00) al cambiar a a. m. se convierte en medianoche', async () => {
    const user = userEvent.setup()
    const onChange = renderTimeSelect('12:00', '12h')
    await chooseSelectMenuOption(user, 'Entrada: a. m. o p. m.', 'a. m.')
    expect(onChange).toHaveBeenCalledWith('00:00')
  })
})

describe('<TimeSelect /> con valor vacio', () => {
  it('muestra "--" y completa con :00 al elegir solo la hora', async () => {
    const user = userEvent.setup()
    const onChange = renderTimeSelect('', '24h')
    expect(screen.getByLabelText('Entrada: hora')).toHaveValue('')
    await chooseSelectMenuOption(user, 'Entrada: hora', '10')
    expect(onChange).toHaveBeenCalledWith('10:00')
  })
})
