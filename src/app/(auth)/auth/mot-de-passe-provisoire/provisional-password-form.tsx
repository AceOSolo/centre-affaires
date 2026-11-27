'use client'

import { useActionState } from 'react'

import { ErrorSummary } from '../../../../components/ui/error-summary.tsx'
import { RequiredMark, RequiredNote } from '../../../../components/ui/obligatoire.tsx'
import { MOT_DE_PASSE_MIN } from '../../../../lib/auth/messages.ts'
import { replaceProvisionalPasswordAction, type ProvisionalFormState } from './actions.ts'

const fieldClass =
  'w-full rounded-sm border border-border bg-background px-3 py-2.5 text-base outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/30 aria-[invalid=true]:border-destructive'
const labelClass = 'block text-sm font-medium text-foreground'
const errorClass = 'mt-1 text-sm text-destructive'

/** Le nouveau mot de passe, deux fois ; le succès mène au back-office. */
export function ProvisionalPasswordForm() {
  const [state, formAction, pending] = useActionState<ProvisionalFormState, FormData>(
    replaceProvisionalPasswordAction,
    null,
  )
  const passwordError = state?.fieldErrors?.password
  const confirmationError = state?.fieldErrors?.confirmation

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <ErrorSummary
        errors={state?.fieldErrors}
        labels={{ password: 'Nouveau mot de passe', confirmation: 'Confirmation' }}
        message={state?.message}
      />
      <RequiredNote />

      <div>
        <label className={labelClass} htmlFor="password">
          Nouveau mot de passe
          <RequiredMark />
        </label>
        <input
          id="password"
          name="password"
          type="password"
          required
          minLength={MOT_DE_PASSE_MIN}
          autoComplete="new-password"
          aria-invalid={passwordError ? true : undefined}
          aria-describedby={passwordError ? 'password-error password-hint' : 'password-hint'}
          className={`${fieldClass} mt-1.5`}
        />
        <p id="password-hint" className="mt-1 text-xs text-muted-foreground">
          {MOT_DE_PASSE_MIN} caractères au minimum, différent du mot de passe provisoire.
        </p>
        {passwordError && (
          <p id="password-error" role="alert" className={errorClass}>
            {passwordError}
          </p>
        )}
      </div>

      <div>
        <label className={labelClass} htmlFor="confirmation">
          Confirmation
          <RequiredMark />
        </label>
        <input
          id="confirmation"
          name="confirmation"
          type="password"
          required
          minLength={MOT_DE_PASSE_MIN}
          autoComplete="new-password"
          aria-invalid={confirmationError ? true : undefined}
          aria-describedby={confirmationError ? 'confirmation-error' : undefined}
          className={`${fieldClass} mt-1.5`}
        />
        {confirmationError && (
          <p id="confirmation-error" role="alert" className={errorClass}>
            {confirmationError}
          </p>
        )}
      </div>

      <button
        type="submit"
        disabled={pending}
        className="mt-1 rounded-md bg-primary px-4 py-2.5 font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-60"
      >
        {pending ? 'Enregistrement…' : 'Enregistrer et entrer'}
      </button>
    </form>
  )
}
