'use client'

import { useActionState } from 'react'

import { ErrorSummary } from '../../components/ui/error-summary.tsx'
import { saveForwardModesAction, type ForwardModesFormState } from './reexpedition-actions.ts'

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const fieldClass =
  'w-full rounded-sm border border-border bg-white px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/40 aria-[invalid=true]:border-destructive tabular'
const primaryButton = `rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors duration-150 ease-out hover:bg-primary-hover disabled:opacity-50 ${focus}`

export type ForwardModeRow = {
  mode: string
  label: string
  enabledName: string
  priceName: string
  enabled: boolean
  /** Prix indicatif en euros, tel qu'à saisir (« 1,52 »), vide sans prix. */
  price: string
}

/**
 * Modes d'envoi d'une réexpédition (ADR 092) : chacun proposé ou non, avec
 * son prix indicatif montré au client au moment du choix. Les frais réels
 * restent ceux que l'accueil relève à l'envoi.
 */
export function ForwardModesForm({ rows }: { rows: ForwardModeRow[] }) {
  const [state, formAction, pending] = useActionState<ForwardModesFormState, FormData>(saveForwardModesAction, null)
  const values = state?.values
  const errors = state?.fieldErrors ?? {}
  const labels = Object.fromEntries(
    rows.flatMap((row) => [
      [row.enabledName, `${row.label} : proposé`],
      [row.priceName, `${row.label} : prix indicatif`],
    ]),
  )

  return (
    <form key={JSON.stringify(values ?? rows)} action={formAction} className="flex flex-col gap-4" noValidate>
      <ErrorSummary errors={state?.fieldErrors} labels={labels} message={state?.error} />
      <div className="relative overflow-x-auto rounded-lg border border-border bg-white">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Modes d’envoi proposés au client et prix indicatif</caption>
          <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Mode d’envoi
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Proposé au client
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Prix indicatif (€)
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => {
              const enabled = values ? values[row.enabledName] === 'on' : row.enabled
              const price = values ? (values[row.priceName] ?? '') : row.price
              const enabledError = errors[row.enabledName]
              const priceError = errors[row.priceName]
              return (
                <tr key={row.mode} className="align-top">
                  <th scope="row" className="px-4 py-3 font-medium">
                    {row.label}
                  </th>
                  <td className="px-4 py-3">
                    <label htmlFor={row.enabledName} className="inline-flex min-h-6 cursor-pointer items-center gap-2">
                      <input
                        id={row.enabledName}
                        name={row.enabledName}
                        type="checkbox"
                        defaultChecked={enabled}
                        aria-invalid={enabledError ? true : undefined}
                        aria-describedby={enabledError ? `${row.enabledName}-error` : undefined}
                        className={`size-4 accent-primary ${focus}`}
                      />
                      Proposé
                    </label>
                    {enabledError && (
                      <p id={`${row.enabledName}-error`} className="mt-1 text-xs text-destructive">
                        {enabledError}
                      </p>
                    )}
                  </td>
                  <td className="w-56 px-4 py-3">
                    <label htmlFor={row.priceName} className="sr-only">
                      Prix indicatif, {row.label}
                    </label>
                    <input
                      id={row.priceName}
                      name={row.priceName}
                      inputMode="decimal"
                      defaultValue={price}
                      aria-invalid={priceError ? true : undefined}
                      aria-describedby={`${row.priceName}-hint${priceError ? ` ${row.priceName}-error` : ''}`}
                      className={fieldClass}
                    />
                    <p id={`${row.priceName}-hint`} className="mt-1 text-xs text-muted-foreground">
                      Par exemple 1,52 ; vide : pas de prix annoncé.
                    </p>
                    {priceError && (
                      <p id={`${row.priceName}-error`} className="mt-1 text-xs text-destructive">
                        {priceError}
                      </p>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={primaryButton}>
          {pending ? 'Enregistrement…' : 'Enregistrer'}
        </button>
        <p aria-live="polite" className="text-sm empty:hidden">
          {state?.ok && <span className="text-primary">{state.ok}</span>}
        </p>
      </div>
    </form>
  )
}
