'use client'

import { useUnsavedChanges } from '@/hooks/useUnsavedChanges'

import { useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { AlertTriangle, Loader2, Star } from 'lucide-react'
import type { CollaboratorRow, RubroRow } from '@/modules/evaluations/types'
import { evaluationSchema, EVALUATION_TYPES } from '@/modules/evaluations/types'
import { averageScore, classifyScore, scoreColor } from '@/modules/evaluations/lib/scoring'
import { createEvaluation } from '@/modules/evaluations/actions/createEvaluation'
import { NotesListInput } from './NotesListInput'
import { Button } from '@/components/ui/Button'
import { INPUT, LABEL, SPINNER } from '@/components/ui/styles'
import { SelectMenu } from '@/components/ui/SelectMenu'
import { DateField } from '@/components/ui/DatePickerButton'
import { Alert } from '@/components/ui/Alert'

interface EvaluationFormProps {
  collaborators: CollaboratorRow[]
  rubros: RubroRow[]
  initialLabId?: number
  onSuccess?: () => void
}

interface ScoreEntry {
  puntaje: number
  observacion: string
  noAplica: boolean
}

export function EvaluationForm({
  collaborators,
  rubros,
  initialLabId,
  onSuccess,
}: EvaluationFormProps) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()

  const scorableRubros = rubros.filter((r) => r.criterioId !== null)

  const [labId, setLabId] = useState<number | ''>(
    initialLabId && collaborators.some((c) => c.labId === initialLabId) ? initialLabId : ''
  )
  const [tipo, setTipo] = useState<(typeof EVALUATION_TYPES)[number]>('Mensual')
  const [periodoInicio, setPeriodoInicio] = useState('')
  const [periodoFin, setPeriodoFin] = useState('')
  const [scores, setScores] = useState<Record<number, ScoreEntry>>(() =>
    Object.fromEntries(
      scorableRubros.map((r) => [r.criterioId!, { puntaje: 8, observacion: '', noAplica: false }])
    )
  )
  const [fortalezas, setFortalezas] = useState<string[]>([])
  const [mejoras, setMejoras] = useState<string[]>([])
  const [comentarios, setComentarios] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const guard = useUnsavedChanges({
    label: 'la evaluación',
    value: { labId, tipo, periodoInicio, periodoFin, scores, fortalezas, mejoras, comentarios },
    busy: isSubmitting,
  })

  const applicable = Object.values(scores).filter((s) => !s.noAplica)
  const promedio = averageScore(applicable.map((s) => s.puntaje))

  function patchScore(criterioId: number, patch: Partial<ScoreEntry>) {
    setScores((prev) => ({ ...prev, [criterioId]: { ...prev[criterioId], ...patch } }))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)

    const parsed = evaluationSchema.safeParse({
      labId: labId === '' ? undefined : labId,
      tipo,
      periodoInicio,
      periodoFin,
      scores: Object.entries(scores).map(([criterioId, s]) => ({
        criterioId: Number(criterioId),
        puntaje: s.noAplica ? null : s.puntaje,
        observacion: s.observacion,
        noAplica: s.noAplica,
      })),
      fortalezas,
      mejoras,
      comentarios,
    })

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Revisá los datos del formulario.')
      return
    }

    setIsSubmitting(true)
    let result: Awaited<ReturnType<typeof createEvaluation>>
    try {
      result = await createEvaluation(parsed.data)
    } catch {
      setError('No se pudo confirmar el registro. Revisá las evaluaciones antes de reintentar.')
      return
    } finally {
      setIsSubmitting(false)
    }

    if (!result.ok) {
      setError(result.error)
      return
    }

    guard.acceptChanges()
    onSuccess?.()
    // Lleva al expediente recien evaluado para ver el resultado.
    const params = new URLSearchParams(searchParams.toString())
    params.set('tab', 'individual')
    params.set('colaborador', String(parsed.data.labId))
    router.push(`${pathname}?${params.toString()}`)
  }

  if (scorableRubros.length === 0) {
    return (
      <div
        role="alert"
        className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
      >
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
        <p>
          No hay rubros de evaluación definidos. Cree al menos uno en “Gestionar rubros” antes de
          evaluar a un colaborador.
        </p>
      </div>
    )
  }

  return (
    <form
      ref={(element) => guard.bindRoot(element)}
      onSubmit={handleSubmit}
      className="space-y-4"
      noValidate
    >
      {error && (
        <Alert>
          <div>{error}</div>
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div>
          <label className={LABEL} htmlFor="eval_colaborador">
            Colaborador
          </label>
          <SelectMenu
            id="eval_colaborador"
            value={String(labId)}
            disabled={isSubmitting}
            onChange={(v) => setLabId(v === '' ? '' : Number(v))}
            placeholder="Seleccioná un colaborador..."
            options={[
              { value: '', label: 'Seleccioná un colaborador...' },
              ...collaborators.map((c) => ({
                value: String(c.labId),
                label: `${c.fullName} — ${c.branchName}`,
              })),
            ]}
          />
        </div>
        <div>
          <label className={LABEL} htmlFor="eval_tipo">
            Tipo de evaluación
          </label>
          <SelectMenu
            id="eval_tipo"
            value={tipo}
            disabled={isSubmitting}
            onChange={(v) => setTipo(v as (typeof EVALUATION_TYPES)[number])}
            options={EVALUATION_TYPES.map((t) => ({ value: t, label: t }))}
          />
        </div>
        <div>
          <label className={LABEL} htmlFor="eval_periodo_inicio">
            Período evaluado — desde
          </label>
          <DateField
            id="eval_periodo_inicio"
            label="Período evaluado — desde"
            value={periodoInicio}
            disabled={isSubmitting}
            maxISO={periodoFin || undefined}
            onChange={setPeriodoInicio}
          />
        </div>
        <div>
          <label className={LABEL} htmlFor="eval_periodo_fin">
            Período evaluado — hasta
          </label>
          <DateField
            id="eval_periodo_fin"
            label="Período evaluado — hasta"
            value={periodoFin}
            disabled={isSubmitting}
            minISO={periodoInicio || undefined}
            onChange={setPeriodoFin}
          />
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
            Calificación por rubro
          </p>
          {promedio !== null && (
            <p className="text-[11px] font-semibold text-slate-500">
              Promedio: <span className="font-bold tabular-nums text-brand-700">{promedio}/10</span>{' '}
              · {classifyScore(promedio).label}
            </p>
          )}
        </div>
        <div className="grid grid-cols-1 gap-x-6 gap-y-4 lg:grid-cols-2">
          {scorableRubros.map((r) => {
            const entry = scores[r.criterioId!]
            return (
              <div
                key={r.criterioId}
                className={`rounded-lg p-2 transition ${entry.noAplica ? 'opacity-60' : ''}`}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <label
                    htmlFor={`score-${r.criterioId}`}
                    className="min-w-0 truncate text-xs font-semibold text-slate-800"
                    title={r.descripcion}
                  >
                    {r.nombre}
                  </label>
                  <span
                    className="shrink-0 text-xs font-bold tabular-nums"
                    style={{ color: entry.noAplica ? '#94a3b8' : scoreColor(entry.puntaje) }}
                  >
                    {entry.noAplica ? 'N/A' : `${entry.puntaje}/10`}
                  </span>
                </div>
                <input
                  id={`score-${r.criterioId}`}
                  type="range"
                  min={0}
                  max={10}
                  step={1}
                  value={entry.puntaje}
                  disabled={isSubmitting || entry.noAplica}
                  onChange={(e) => patchScore(r.criterioId!, { puntaje: Number(e.target.value) })}
                  className="mt-1 w-full pointer-coarse:h-8 disabled:opacity-40"
                  style={{ accentColor: scoreColor(entry.puntaje) }}
                />
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    value={entry.observacion}
                    disabled={isSubmitting || entry.noAplica}
                    onChange={(e) => patchScore(r.criterioId!, { observacion: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 pointer-coarse:min-h-11 text-[11px] text-slate-700 shadow-sm transition placeholder:text-slate-300 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-600/10 disabled:cursor-not-allowed disabled:bg-slate-50"
                    placeholder="Observaciones (opcional)"
                  />
                  <label className="flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-500 pointer-coarse:min-h-11 pointer-coarse:gap-2 pointer-coarse:text-xs">
                    <input
                      type="checkbox"
                      checked={entry.noAplica}
                      disabled={isSubmitting}
                      onChange={(e) => patchScore(r.criterioId!, { noAplica: e.target.checked })}
                      className="h-3.5 w-3.5 rounded border-slate-300 accent-brand-600 pointer-coarse:h-5 pointer-coarse:w-5"
                    />
                    No aplica
                  </label>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <NotesListInput
          label="Puntos fuertes"
          placeholder="Ej: Compromiso con las guardias"
          items={fortalezas}
          disabled={isSubmitting}
          onChange={setFortalezas}
        />
        <NotesListInput
          label="Aspectos a mejorar"
          placeholder="Ej: Orden"
          items={mejoras}
          disabled={isSubmitting}
          onChange={setMejoras}
        />
      </div>

      <div>
        <label className={LABEL} htmlFor="eval_comentarios">
          Comentarios de liderazgo
        </label>
        <textarea
          id="eval_comentarios"
          rows={3}
          value={comentarios}
          disabled={isSubmitting}
          onChange={(e) => setComentarios(e.target.value)}
          className={`${INPUT} resize-none`}
          placeholder="Observaciones generales sobre la proyección del colaborador..."
        />
      </div>

      <Button type="submit" disabled={isSubmitting} size="lg" block>
        {isSubmitting ? (
          <>
            <Loader2 className={SPINNER} /> Registrando evaluación
          </>
        ) : (
          <>
            <Star className="h-3.5 w-3.5" /> Guardar evaluación
          </>
        )}
      </Button>
    </form>
  )
}
