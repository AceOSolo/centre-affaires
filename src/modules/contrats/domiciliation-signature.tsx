'use client'

import { useActionState, useId } from 'react'

import { RequiredMark } from '../../components/ui/obligatoire.tsx'
import { signAgreementAction, type SignatureState } from './domiciliation-compte-actions.ts'

const field =
  'min-h-11 w-full rounded-lg border border-border bg-white px-3 py-2 text-base outline-none transition-colors duration-150 ease-out focus:border-accent focus:ring-2 focus:ring-accent/40 aria-[invalid=true]:border-destructive sm:text-sm'

/**
 * Signature du contrat de domiciliation, dans l'espace client (ADR 091) :
 * « J'ai lu le contrat et je le signe », puis le prénom et le nom. Signature
 * électronique simple : la base horodate, le site garde l'adresse IP et le
 * navigateur ; le PDF signé est celui que le client vient d'ouvrir, figé.
 *
 * Mobile d'abord : cibles de 44 px, une colonne. En cas d'échec, un résumé
 * focusable en tête, et chaque erreur sous son champ.
 */
export function SignatureForm({ clientId, agreementId }: { clientId: string; agreementId: string }) {
  const [state, formAction, pending] = useActionState<SignatureState, FormData>(signAgreementAction, null)
  const id = useId()
  const consentId = `${id}-accord`
  const nameId = `${id}-nom`
  const errors = state?.errors ?? {}
  const failed = Object.keys(errors).length > 0

  if (state?.ok) {
    return (
      <p role="status" className="rounded-lg border border-accent bg-accent/10 px-4 py-3 text-sm text-primary">
        {state.ok}
      </p>
    )
  }

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="agreementId" value={agreementId} />

      {failed && (
        <div
          role="alert"
          tabIndex={-1}
          ref={(node) => node?.focus()}
          className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <p className="font-medium text-destructive">La signature n’est pas complète :</p>
          <ul className="mt-1 list-disc pl-5">
            {errors.consent && (
              <li>
                <a href={`#${consentId}`} className="underline underline-offset-2">
                  {errors.consent}
                </a>
              </li>
            )}
            {errors.name && (
              <li>
                <a href={`#${nameId}`} className="underline underline-offset-2">
                  {errors.name}
                </a>
              </li>
            )}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <label htmlFor={consentId} className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
          <input
            id={consentId}
            type="checkbox"
            name="consent"
            required
            aria-required="true"
            aria-invalid={errors.consent ? true : undefined}
            aria-describedby={errors.consent ? `${consentId}-erreur` : undefined}
            className="mt-0.5 size-5 shrink-0 accent-primary"
          />
          <span>
            J’ai lu le contrat de domiciliation et je le signe au nom de la société.
            <RequiredMark />
          </span>
        </label>
        {errors.consent && (
          <p id={`${consentId}-erreur`} role="alert" className="text-sm text-destructive">
            {errors.consent}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={nameId} className="text-sm font-medium">
          Prénom et nom du signataire
          <RequiredMark />
        </label>
        <input
          id={nameId}
          name="name"
          type="text"
          autoComplete="name"
          required
          aria-required="true"
          maxLength={120}
          defaultValue={state?.name ?? ''}
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={errors.name ? `${nameId}-erreur` : `${nameId}-aide`}
          className={field}
        />
        <p id={`${nameId}-aide`} className="text-sm text-muted-foreground">
          La date, l’heure et l’adresse de connexion de la signature sont enregistrées avec le contrat.
        </p>
        {errors.name && (
          <p id={`${nameId}-erreur`} role="alert" className="text-sm text-destructive">
            {errors.name}
          </p>
        )}
      </div>

      <button
        type="submit"
        disabled={pending}
        className="inline-flex min-h-11 items-center justify-center rounded-xl bg-primary px-5 py-2 text-sm font-medium text-primary-foreground transition-colors duration-150 ease-out hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60 sm:self-start"
      >
        {pending ? 'Signature en cours…' : 'Signer le contrat'}
      </button>
      {state?.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
    </form>
  )
}
