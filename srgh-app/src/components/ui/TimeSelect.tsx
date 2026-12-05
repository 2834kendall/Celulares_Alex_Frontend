'use client'

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import { useController, type Control, type FieldValues, type Path } from 'react-hook-form'
import { SelectMenu, placeList, type SelectMenuOption } from '@/components/ui/SelectMenu'
import { useFormatoHora } from '@/lib/time/FormatoHoraContext'
import { cn } from '@/lib/utils/cn'

// Clases propias del trigger (no el default de SelectMenu): fondo celeste
// tenue y texto de marca en negrita, mas angosto que un select comun porque
// solo tiene que caber "a. m."/"p. m.". Via `triggerClassName`, que REEMPLAZA
// las clases default en vez de mezclarse — `cn()` en este proyecto no
// resuelve conflictos de color, asi que apilar un bg propio sobre el
// `bg-white` default dejaria dos clases de fondo compitiendo.
const AM_PM_TRIGGER =
  'flex items-center justify-between gap-1 rounded-xl border border-slate-200 bg-slate-50 py-2 pl-2.5 pr-1.5 text-xs font-bold whitespace-nowrap text-brand-700 shadow-sm outline-none transition hover:border-slate-300 focus:border-brand-600 focus:ring-4 focus:ring-brand-600/10 disabled:cursor-not-allowed disabled:text-slate-400 pointer-coarse:min-h-11'

const pad = (n: number) => String(n).padStart(2, '0')

const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, m) => ({ value: pad(m), label: pad(m) }))
const HOUR_OPTIONS_24 = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: pad(h) }))
// 1..12, como el reloj: el 12 va al final y no arriba del 1.
const HOUR_OPTIONS_12 = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1),
  label: String(i + 1),
}))
const MERIDIEM_OPTIONS = [
  { value: 'AM', label: 'a. m.' },
  { value: 'PM', label: 'p. m.' },
]

type Meridiem = 'AM' | 'PM'

interface Parts {
  /** 0-23, o null si el valor esta vacio o mal formado. */
  hour: number | null
  minute: number | null
}

function parse(value: string): Parts {
  const match = /^(\d{1,2}):(\d{2})/.exec(value)
  if (!match) return { hour: null, minute: null }
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return { hour: null, minute: null }
  return { hour, minute }
}

function toValue(hour: number, minute: number): string {
  return `${pad(hour)}:${pad(minute)}`
}

export function meridiemOf(hour: number): Meridiem {
  return hour >= 12 ? 'PM' : 'AM'
}

/** 0→12, 13→1: la hora que se ve en el reloj de 12 horas. */
export function toHour12(hour: number): number {
  return hour % 12 || 12
}

/** Hora de 12h + a. m./p. m. → 0-23. 12 a. m. es medianoche, 12 p. m. mediodia. */
export function toHour24(hour12: number, meridiem: Meridiem): number {
  return (hour12 % 12) + (meridiem === 'PM' ? 12 : 0)
}

interface NumberFieldProps {
  id?: string
  ariaLabel: string
  /** Numero que se ve (la hora ya pasada a 12h si corresponde), o null. */
  value: number | null
  min: number
  max: number
  format: (n: number) => string
  options: SelectMenuOption[]
  onCommit: (n: number) => void
  /** Se completaron los digitos: TimeSelect pasa el foco a los minutos. */
  onFilled?: () => void
  disabled?: boolean
  invalid?: boolean
  inputRef?: React.RefObject<HTMLInputElement | null>
}

/**
 * Hora o minutos que se pueden ESCRIBIR (QA: con solo la lista habia que
 * abrirla y buscar entre 60 minutos). Mientras tiene el foco guarda lo
 * tecleado en un borrador propio: si no, al escribir "1" para llegar a "17"
 * el valor controlado lo reescribiria como "01" antes del segundo digito.
 * Cada numero valido se emite enseguida; uno fuera de rango no se emite y al
 * salir del campo vuelve a verse el ultimo valido.
 *
 * Clic abre la misma lista de antes, y las flechas suben o bajan de a uno.
 */
function NumberField({
  id,
  ariaLabel,
  value,
  min,
  max,
  format,
  options,
  onCommit,
  onFilled,
  disabled = false,
  invalid = false,
  inputRef,
}: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [highlighted, setHighlighted] = useState(0)
  const ownRef = useRef<HTMLInputElement>(null)
  const ref = inputRef ?? ownRef
  const containerRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const listboxId = useId()

  const shown = draft ?? (value === null ? '' : format(value))

  useLayoutEffect(() => {
    if (open) placeList(panelRef.current, containerRef.current)
  }, [open])

  useEffect(() => {
    if (!open) return
    function onMouseDown(e: MouseEvent) {
      const target = e.target as Node
      if (containerRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(false)
    }
    function onScrollOrResize(e: Event) {
      if (e.target instanceof Node && panelRef.current?.contains(e.target)) return
      placeList(panelRef.current, containerRef.current)
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${highlighted}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [open, highlighted])

  function indexOf(n: number | null) {
    return n === null ? -1 : options.findIndex((o) => Number(o.value) === n)
  }

  function openList() {
    const index = indexOf(value)
    setHighlighted(index >= 0 ? index : 0)
    setOpen(true)
  }

  function choose(n: number) {
    onCommit(n)
    setDraft(null)
    setOpen(false)
  }

  function onType(raw: string) {
    const digits = raw.replace(/\D/g, '').slice(0, 2)
    if (digits === '') {
      setDraft('')
      return
    }
    const n = Number(digits)
    if (n < min || n > max) {
      // Un primer digito que todavia puede completar una hora valida ("0" en
      // 12h, que espera el "8") se muestra; un numero imposible ("25", o
      // "99" pegado) no: vuelve a verse el ultimo valido, que es el que se
      // guardaria. Si no, el campo mostraba un valor que no era el del form.
      setDraft(digits.length < 2 ? digits : null)
      return
    }
    onCommit(n)
    const index = indexOf(n)
    if (index >= 0) setHighlighted(index)
    // Completo si ya son dos digitos o si otro digito se pasaria del maximo
    // ("3" en 24h no puede ser 30-39: ya es las 3).
    if (digits.length === 2 || n * 10 > max) {
      // Sin borrador: el campo muestra el valor con su formato ("07") y el
      // proximo digito empieza de nuevo. Si quedaba "7", el siguiente
      // armaba "73" (en los minutos de 24h el foco no se va a otro campo).
      setDraft(null)
      setOpen(false)
      onFilled?.()
    } else {
      setDraft(digits)
    }
  }

  function step(delta: number) {
    const base = value ?? (delta > 0 ? max : min)
    const span = max - min + 1
    const next = ((((base - min + delta) % span) + span) % span) + min
    setDraft(null)
    onCommit(next)
  }

  /**
   * Un digito tecleado. Los digitos se toman uno a uno y no del texto del
   * campo: un clic en un campo que ya tiene el foco deja el cursor sin
   * seleccion, y con dos digitos escritos `maxLength` bloquearia la tecla.
   * Ademas, reescribir el mismo numero ("2" sobre "2") no dispara onChange y
   * no pasaria a minutos. Con el borrador vacio o ya completo, cada digito
   * empieza de nuevo.
   */
  function typeDigit(digit: string) {
    setOpen(false)
    const base = draft !== null && draft.length < 2 ? draft : ''
    onType(base + digit)
  }

  /** Borrar deja el campo esperando digitos nuevos; al salir vuelve el valor. */
  function clearDraft() {
    setOpen(false)
    setDraft('')
  }

  // El teclado del celular (Android) manda `key: "Unidentified"` en keydown,
  // asi que ahi los digitos llegan solo por `beforeinput`. Con escritorio no
  // se duplican: el keydown ya cancelado no genera beforeinput. Va con
  // listener nativo porque el onBeforeInput de React no trae `inputType`.
  function onBeforeInput(e: InputEvent) {
    if (e.inputType.startsWith('delete')) {
      e.preventDefault()
      clearDraft()
      return
    }
    if (!e.inputType.startsWith('insert') || e.inputType === 'insertFromPaste') return
    e.preventDefault()
    const digits = (e.data ?? '').replace(/\D/g, '')
    if (digits.length === 1) typeDigit(digits)
    else if (digits.length > 1) {
      setOpen(false)
      onType(digits.slice(0, 2))
    }
  }
  // El listener nativo lee siempre la ultima version (con el borrador del
  // render actual); se actualiza despues de cada render.
  const beforeInputRef = useRef(onBeforeInput)
  useLayoutEffect(() => {
    beforeInputRef.current = onBeforeInput
  })
  useEffect(() => {
    const input = ref.current
    if (!input) return
    const listener = (e: Event) => beforeInputRef.current(e as InputEvent)
    input.addEventListener('beforeinput', listener)
    return () => input.removeEventListener('beforeinput', listener)
  }, [ref])

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (/^\d$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      typeDigit(e.key)
      return
    }
    // Borrar no emite nada: antes, con el cursor al final de "15", Backspace
    // dejaba "1" y guardaba el minuto 01 sin querer.
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      clearDraft()
      return
    }
    // Cualquier otro caracter (una letra, un espacio) no entra: antes
    // reemplazaba el numero seleccionado y el campo quedaba vacio hasta salir.
    // Cierra la lista y descarta el digito a medias: "a"/"p" (que TimeSelect
    // ya uso para a. m./p. m.) no deben dejar una opcion resaltada para el
    // proximo Enter, ni que "1", "a", "2" termine en las 12.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      setOpen(false)
      setDraft(null)
      return
    }
    if (open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlighted((h) =>
          e.key === 'ArrowDown' ? Math.min(h + 1, options.length - 1) : Math.max(h - 1, 0)
        )
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const match = options[highlighted]
        if (match) choose(Number(match.value))
        return
      }
      if (e.key === 'Escape') {
        // Mismo trato que SelectMenu: el Modal que lo contiene no se cierra.
        e.preventDefault()
        setOpen(false)
        return
      }
      if (e.key === 'Tab') setOpen(false)
      return
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      step(e.key === 'ArrowUp' ? 1 : -1)
    } else if (e.key === 'Enter') {
      // Como el selector de antes: Enter abre la lista, no envia el
      // formulario a medio llenar.
      e.preventDefault()
      openList()
    }
  }

  return (
    <div ref={containerRef} className="relative min-w-0 flex-1">
      <input
        ref={ref}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        maxLength={2}
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        // El foco se queda en el campo mientras se recorre la lista: asi el
        // lector de pantalla anuncia la opcion resaltada.
        aria-activedescendant={open ? `${listboxId}-${highlighted}` : undefined}
        aria-autocomplete="none"
        aria-invalid={invalid || undefined}
        disabled={disabled}
        placeholder="--"
        value={shown}
        onChange={(e) => onType(e.target.value)}
        onPaste={(e) => {
          // Pegar reemplaza el numero, haya o no texto seleccionado.
          e.preventDefault()
          const digits = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 2)
          if (!digits) return
          setOpen(false)
          onType(digits)
        }}
        onFocus={(e) => e.target.select()}
        onBlur={(e) => {
          setDraft(null)
          // El foco paso a otro campo (Tab, o "Siguiente" del teclado del
          // celular): la lista no queda abierta detras. Un clic en la lista
          // no cuenta: sus opciones no le sacan el foco al campo.
          const next = e.relatedTarget
          if (next && !panelRef.current?.contains(next)) setOpen(false)
        }}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={cn(
          'w-full rounded-xl border border-slate-200 bg-white py-2 pr-7 pl-3 text-sm font-medium text-slate-800 tabular-nums shadow-sm transition outline-none placeholder:font-normal placeholder:text-slate-400 hover:border-slate-300 focus:border-brand-600 focus:ring-4 focus:ring-brand-600/10 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-400 pointer-coarse:min-h-11',
          invalid && 'border-rose-400 focus:ring-rose-400/20'
        )}
      />
      <ChevronDown
        className="pointer-events-none absolute top-1/2 right-2 h-4 w-4 -translate-y-1/2 text-slate-400"
        aria-hidden="true"
      />

      {open &&
        createPortal(
          <div
            ref={panelRef}
            className="animate-fade-in fixed top-0 left-0 z-60 flex max-h-64 w-max flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg"
          >
            <ul
              ref={listRef}
              id={listboxId}
              role="listbox"
              aria-label={`Opciones de ${ariaLabel}`}
              className="min-h-0 flex-1 overflow-y-auto py-1"
            >
              {options.map((o, i) => {
                const selected = Number(o.value) === value
                return (
                  <li
                    key={o.value}
                    id={`${listboxId}-${i}`}
                    role="option"
                    aria-selected={selected}
                    data-index={i}
                  >
                    <button
                      type="button"
                      tabIndex={-1}
                      // Sin esto el clic le saca el foco al campo antes de elegir.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => choose(Number(o.value))}
                      onMouseEnter={() => setHighlighted(i)}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition outline-none pointer-coarse:min-h-11',
                        i === highlighted && 'bg-brand-50'
                      )}
                    >
                      <span className="font-medium text-slate-800">{o.label}</span>
                      {selected && (
                        <Check className="h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>,
          document.body
        )}
    </div>
  )
}

interface TimeSelectProps {
  /** Valor en formato 24h "HH:MM" — siempre, sin importar como se muestre. */
  value: string
  /** Devuelve siempre "HH:MM" en 24h. */
  onChange: (value: string) => void
  /**
   * Nombre del campo ("Hora de entrada"). Se usa para nombrar cada uno de
   * los selectores ante lectores de pantalla y en las pruebas: un
   * `<label htmlFor>` no alcanza porque el control son dos o tres botones.
   */
  label: string
  /** Va al selector de la hora, para que un `<label htmlFor>` lo enfoque. */
  id?: string
  disabled?: boolean
  invalid?: boolean
}

/**
 * Selector de hora que respeta el formato 12/24h de Configuración.
 *
 * Reemplaza al `<input type="time">` nativo, que dibuja el navegador segun
 * el idioma del SISTEMA OPERATIVO (en un Windows en ingles salia "AM/PM" y
 * en otro equipo 24h) y no hay forma de forzarlo desde la pagina. Aca son
 * selectores propios: hora + minutos, y a. m./p. m. solo en formato 12h.
 *
 * El contrato hacia afuera no cambia con el formato: entra y sale "HH:MM"
 * en 24h, que es lo que guardan la base, los esquemas zod y la logica de
 * asistencia. El formato es solo lo que ve la persona.
 */
export function TimeSelect({
  value,
  onChange,
  label,
  id,
  disabled = false,
  invalid = false,
}: TimeSelectProps) {
  const formato = useFormatoHora()
  const { hour, minute } = parse(value)
  const is12h = formato === '12h'

  // Un valor vacio (break recien activado, campo opcional) se completa con
  // lo que falte al elegir la primera parte: hora → HH:00, minutos → 00:MM
  // (en 12h, "12 a. m."). Nunca se emite un valor a medias.
  const currentHour = hour ?? 0
  const currentMinute = minute ?? 0

  const minuteRef = useRef<HTMLInputElement>(null)
  const meridiemRef = useRef<HTMLDivElement>(null)

  function onHourChange(picked: number) {
    const next = is12h ? toHour24(picked, meridiemOf(currentHour)) : picked
    onChange(toValue(next, currentMinute))
  }

  function onMinuteChange(picked: number) {
    onChange(toValue(currentHour, picked))
  }

  function onMeridiemChange(v: string) {
    onChange(toValue(toHour24(toHour12(currentHour), v as Meridiem), currentMinute))
  }

  /**
   * En 12h, "a" o "p" fijan a. m./p. m. desde cualquiera de las tres partes,
   * como el `<input type="time">` nativo. Sin esto, escribir "11" sobre
   * "12:00 p. m." dejaba las 11 de la NOCHE: el numero cambiaba y el
   * a. m./p. m. se quedaba, y habia que ir a buscarlo con el mouse.
   * En captura para ganarle al typeahead del SelectMenu, que solo
   * resaltaria la opcion y abriria la lista: ahi se corta el evento. En la
   * hora o los minutos sigue de largo, para que el campo cierre su lista.
   */
  function onKeyDownCapture(e: React.KeyboardEvent) {
    if (!is12h || disabled || e.ctrlKey || e.metaKey || e.altKey) return
    const key = e.key.toLowerCase()
    if (key !== 'a' && key !== 'p') return
    e.preventDefault()
    // Con la lista del a. m./p. m. abierta, la letra sigue tambien a su
    // typeahead, que resalta esa misma opcion: un Enter despues no vuelve a
    // la anterior. Cerrada, se corta para que no la abra.
    const trigger = meridiemRef.current?.querySelector('button')
    if (trigger?.contains(e.target as Node) && trigger.getAttribute('aria-expanded') !== 'true') {
      e.stopPropagation()
    }
    const picked: Meridiem = key === 'a' ? 'AM' : 'PM'
    if (hour !== null && meridiemOf(hour) === picked) return
    onMeridiemChange(picked)
  }

  return (
    <div className="flex items-center gap-1.5" onKeyDownCapture={onKeyDownCapture}>
      <NumberField
        id={id}
        ariaLabel={`${label}: hora`}
        value={hour === null ? null : is12h ? toHour12(hour) : hour}
        min={is12h ? 1 : 0}
        max={is12h ? 12 : 23}
        format={is12h ? String : pad}
        options={is12h ? HOUR_OPTIONS_12 : HOUR_OPTIONS_24}
        onCommit={onHourChange}
        onFilled={() => minuteRef.current?.focus()}
        disabled={disabled}
        invalid={invalid}
      />
      <span className="text-sm font-bold text-slate-400" aria-hidden="true">
        :
      </span>
      <NumberField
        ariaLabel={`${label}: minutos`}
        value={minute}
        min={0}
        max={59}
        format={pad}
        options={MINUTE_OPTIONS}
        onCommit={onMinuteChange}
        // En 12h el foco sigue al a. m./p. m., para que se vea y se confirme
        // en vez de quedar con el de antes sin darse cuenta.
        onFilled={
          is12h
            ? () => meridiemRef.current?.querySelector<HTMLElement>('button')?.focus()
            : undefined
        }
        disabled={disabled}
        invalid={invalid}
        inputRef={minuteRef}
      />
      {is12h && (
        <div ref={meridiemRef} className="shrink-0">
          <SelectMenu
            ariaLabel={`${label}: a. m. o p. m.`}
            value={hour === null ? '' : meridiemOf(hour)}
            onChange={onMeridiemChange}
            options={MERIDIEM_OPTIONS}
            placeholder="--"
            disabled={disabled}
            triggerClassName={AM_PM_TRIGGER}
          />
        </div>
      )}
    </div>
  )
}

interface ControlledTimeSelectProps<T extends FieldValues> extends Omit<
  TimeSelectProps,
  'value' | 'onChange'
> {
  control: Control<T>
  name: Path<T>
}

/**
 * Puente entre React Hook Form y TimeSelect (mismo criterio que
 * ControlledSelectMenu: `register()` necesita un input nativo).
 */
export function ControlledTimeSelect<T extends FieldValues>({
  control,
  name,
  ...rest
}: ControlledTimeSelectProps<T>) {
  const {
    field: { value, onChange },
  } = useController({ name, control })

  return <TimeSelect {...rest} value={typeof value === 'string' ? value : ''} onChange={onChange} />
}
