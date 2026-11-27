'use client'

import { useActionState } from 'react'

import { ErrorSummary } from '../../components/ui/error-summary.tsx'
import {
  saveClientMailBillingAction,
  saveMailBillingSettingsAction,
  type MailBillingFormState,
} from './facturation-actions.ts'
import { mailBillingModeHints, mailBillingModeLabels, MAX_MONTHLY_DAY } from './facturation-regles.ts'
import { mailBillingModes, type MailBillingMode } from './schema-facturation.ts'

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const fieldClass =
  'rounded-sm border border-border bg-white px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/40 aria-[invalid=true]:border-destructive'
const primaryButton = `rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors duration-150 ease-out hover:bg-primary-hover disabled:opacity-50 ${focus}`

function Outcome({ state }: { state: MailBillingFormState }) {
  return (
    <p aria-live="polite" className="text-sm empty:hidden">
      {state?.ok && <span className="text-primary">{state.ok}</span>}
      {state?.error && !state.fieldErrors && <span className="text-destructive">{state.error}</span>}
    </p>
  )
}

/**
 * Réglage du centre (ADR 093) : le mode de facturation du courrier de tout
 * client qui n'en a pas un à lui, et le jour de l'envoi mensuel.
 */
export function MailBillingSettingsForm({ defaultMode, monthlyDay }: { defaultMode: MailBillingMode; monthlyDay: number }) {
  const [state, formAction, pending] = useActionState<MailBillingFormState, FormData>(saveMailBillingSettingsAction, null)
  const values = state?.values
  const errors = state?.fieldErrors ?? {}
  const mode = values?.defaultMode ?? defaultMode
  const day = values?.monthlyDay ?? String(monthlyDay)

  return (
    <form key={JSON.stringify(values ?? { defaultMode, monthlyDay })} action={formAction} className="flex flex-col gap-5" noValidate>
      <ErrorSummary
        errors={state?.fieldErrors}
        labels={{ defaultMode: 'Mode par défaut', monthlyDay: 'Jour de l’envoi mensuel' }}
        message={state?.error}
      />
      <fieldset
        className="flex flex-col gap-2"
        aria-invalid={errors.defaultMode ? true : undefined}
        aria-describedby={errors.defaultMode ? 'defaultMode-error' : undefined}
      >
        <legend id="defaultMode" tabIndex={-1} className="mb-1 text-sm font-medium">
          Mode par défaut
        </legend>
        {mailBillingModes.map((option) => (
          <label key={option} className="flex cursor-pointer items-start gap-2 text-sm">
            <input
              type="radio"
              name="defaultMode"
              value={option}
              defaultChecked={mode === option}
              className={`mt-0.5 size-4 accent-primary ${focus}`}
            />
            <span>
              <span className="font-medium">{mailBillingModeLabels[option]}</span>
              <span className="block text-muted-foreground">{mailBillingModeHints[option]}</span>
            </span>
          </label>
        ))}
        {errors.defaultMode && (
          <p id="defaultMode-error" role="alert" className="text-xs text-destructive">
            {errors.defaultMode}
          </p>
        )}
      </fieldset>

      <div className="flex flex-col gap-1">
        <label htmlFor="monthlyDay" className="text-sm font-medium">
          Jour de l’envoi mensuel
        </label>
        <input
          id="monthlyDay"
          name="monthlyDay"
          inputMode="numeric"
          defaultValue={day}
          aria-invalid={errors.monthlyDay ? true : undefined}
          aria-describedby={`monthlyDay-hint${errors.monthlyDay ? ' monthlyDay-error' : ''}`}
          className={`w-24 tabular ${fieldClass}`}
        />
        <p id="monthlyDay-hint" className="max-w-prose text-xs text-muted-foreground">
          De 1 à {MAX_MONTHLY_DAY}. Les actes d’un mois partent ce jour-là du mois suivant : avec 1, ceux de
          novembre partent le 1er décembre.
        </p>
        {errors.monthlyDay && (
          <p id="monthlyDay-error" role="alert" className="text-xs text-destructive">
            {errors.monthlyDay}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={primaryButton}>
          {pending ? 'Enregistrement…' : 'Enregistrer'}
        </button>
        <Outcome state={state} />
      </div>
    </form>
  )
}

/** Fiche client : son mode, ou celui du centre. */
export function ClientMailBillingForm({
  clientId,
  own,
  centreLabel,
  disabled,
}: {
  clientId: string
  own: MailBillingMode | null
  /** « Comme le centre (mensuel, le 1er) ». */
  centreLabel: string
  disabled?: boolean
}) {
  const [state, formAction, pending] = useActionState<MailBillingFormState, FormData>(saveClientMailBillingAction, null)
  const error = state?.fieldErrors?.mode

  return (
    <form action={formAction} className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="clientId" value={clientId} />
      <div className="flex flex-col gap-1">
        <label htmlFor="mail-billing-mode" className="text-xs text-muted-foreground">
          Facturation du courrier
        </label>
        <select
          id="mail-billing-mode"
          name="mode"
          defaultValue={own ?? 'centre'}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'mail-billing-mode-error' : undefined}
          className={`min-h-9 ${fieldClass}`}
        >
          <option value="centre">{centreLabel}</option>
          {mailBillingModes.map((mode) => (
            <option key={mode} value={mode}>
              {mailBillingModeLabels[mode]}
            </option>
          ))}
        </select>
      </div>
      <button type="submit" disabled={pending || disabled} className={primaryButton}>
        {pending ? 'Enregistrement…' : 'Enregistrer'}
      </button>
      <Outcome state={state} />
      {error && (
        <p id="mail-billing-mode-error" role="alert" className="basis-full text-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  )
}
