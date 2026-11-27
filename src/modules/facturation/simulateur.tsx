'use client'

import { useActionState } from 'react'

import { ErrorSummary } from '../../components/ui/error-summary.tsx'
import { simulateQuoteAction, type SimulationState } from './simulateur-actions.ts'

const fieldClass =
  'w-full rounded-sm border border-border bg-white px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/40 aria-[invalid=true]:border-destructive'
const labelClass = 'block text-sm font-medium text-foreground'

const labels: Record<string, string> = {
  resourceId: 'Ressource',
  date: 'Jour',
  start: 'Début',
  duration: 'Durée',
}

/**
 * Simulateur des tarifs (ADR 088) : l'exploitant saisit une durée et lit
 * l'unité et le prix que le devis retiendrait, pour vérifier ses réglages.
 */
export function QuoteSimulator({
  resources,
  today,
}: {
  resources: readonly { id: string; label: string }[]
  today: string
}) {
  const [state, formAction, pending] = useActionState<SimulationState, FormData>(simulateQuoteAction, null)
  const value = (name: string, fallback = '') => state?.values?.[name] ?? fallback
  const error = (name: string) => state?.fieldErrors?.[name]
  const errorProps = (name: string) =>
    error(name) ? { 'aria-invalid': true, 'aria-describedby': `${name}-error` } : {}
  const errorText = (name: string) =>
    error(name) ? (
      <p id={`${name}-error`} role="alert" className="mt-1 text-xs text-destructive">
        {error(name)}
      </p>
    ) : null

  return (
    <section aria-labelledby="simulateur-title" className="rounded-lg border border-border bg-white px-5 py-4">
      <h2 id="simulateur-title" className="text-base font-semibold tracking-tight">
        Simulateur
      </h2>
      <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">
        Saisissez une durée : le simulateur donne l’unité et le prix que le devis de la réservation
        retiendrait, avec les réglages et les grilles d’aujourd’hui. Rien n’est enregistré.
      </p>
      <form
        key={JSON.stringify(state?.values ?? {})}
        action={formAction}
        className="mt-4 flex flex-col gap-4"
      >
        <ErrorSummary errors={state?.fieldErrors} labels={labels} />
        <div className="grid gap-4 sm:grid-cols-[2fr_1fr_1fr_1fr]">
          <div>
            <label htmlFor="resourceId" className={labelClass}>
              Ressource
            </label>
            <select
              id="resourceId"
              name="resourceId"
              defaultValue={value('resourceId', resources[0]?.id ?? '')}
              className={`${fieldClass} mt-1`}
              {...errorProps('resourceId')}
            >
              {resources.map((resource) => (
                <option key={resource.id} value={resource.id}>
                  {resource.label}
                </option>
              ))}
            </select>
            {errorText('resourceId')}
          </div>
          <div>
            <label htmlFor="date" className={labelClass}>
              Jour
            </label>
            <input
              id="date"
              name="date"
              type="date"
              defaultValue={value('date', today)}
              className={`${fieldClass} mt-1 tabular`}
              {...errorProps('date')}
            />
            {errorText('date')}
          </div>
          <div>
            <label htmlFor="start" className={labelClass}>
              Début
            </label>
            <input
              id="start"
              name="start"
              type="time"
              defaultValue={value('start', '08:00')}
              className={`${fieldClass} mt-1 tabular`}
              {...errorProps('start')}
            />
            {errorText('start')}
          </div>
          <div>
            <label htmlFor="duration" className={labelClass}>
              Durée
            </label>
            <input
              id="duration"
              name="duration"
              defaultValue={value('duration', '4 h 10')}
              autoComplete="off"
              aria-describedby={error('duration') ? 'duration-error' : 'duration-hint'}
              aria-invalid={error('duration') ? true : undefined}
              className={`${fieldClass} mt-1 tabular`}
            />
            <p id="duration-hint" className="mt-1 text-xs text-muted-foreground">
              4 h 10, 3,5, 45 min, 50 h…
            </p>
            {errorText('duration')}
          </div>
        </div>
        <div>
          <button
            type="submit"
            disabled={pending || resources.length === 0}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-50"
          >
            {pending ? 'Calcul…' : 'Calculer le prix'}
          </button>
        </div>
      </form>

      {/* Place réservée au résultat : pas de saut de mise en page au calcul. */}
      <div aria-live="polite" className="mt-4 min-h-12">
        {state?.failure && (
          <p className="rounded-md border border-statut-conflit/40 px-4 py-3 text-sm">
            <strong className="font-medium">Pas de prix</strong> — {state.failure}
          </p>
        )}
        {state?.result && (
          <div className="flex flex-col gap-3">
            <p className="text-sm">
              <span className="text-muted-foreground">{state.result.period} : </span>
              <strong className="font-semibold">
                {state.result.quantity} × {state.result.unit.toLocaleLowerCase('fr-FR')} à{' '}
                <span className="tabular">{state.result.unitPrice}</span> ={' '}
                <span className="tabular">{state.result.net}</span> HT
              </strong>{' '}
              <span className="text-muted-foreground">
                (TVA <span className="tabular">{state.result.vat}</span>, soit{' '}
                <span className="tabular">{state.result.total}</span> TTC)
              </span>
            </p>
            <p className="text-sm text-muted-foreground">{state.result.reason}</p>
            {state.result.options.length > 1 && (
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">Les unités que la grille propose pour ce créneau</caption>
                  <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Unité</th>
                      <th className="px-3 py-2 text-right font-medium">Quantité</th>
                      <th className="px-3 py-2 text-right font-medium">Prix unitaire HT</th>
                      <th className="px-3 py-2 text-right font-medium">Montant HT</th>
                      <th className="px-3 py-2 font-medium">Retenue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {state.result.options.map((option) => (
                      <tr key={option.unit}>
                        <td className="px-3 py-2">{option.unit}</td>
                        <td className="px-3 py-2 text-right tabular">{option.quantity}</td>
                        <td className="px-3 py-2 text-right tabular">{option.unitPrice}</td>
                        <td className="px-3 py-2 text-right tabular">{option.gross}</td>
                        <td className="px-3 py-2">{option.retained ? 'Oui' : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
