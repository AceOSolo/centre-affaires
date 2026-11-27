'use client'

import { useActionState } from 'react'

import { ErrorSummary } from '../../components/ui/error-summary.tsx'
import { acceptProposalAction, type AcceptanceState } from './parcours-devis-actions.ts'
import { ACCEPTANCE_NAME_MAX } from './parcours-devis.ts'

const labels = { accepte: 'J’accepte ce devis', nom: 'Votre nom et votre prénom' }

/**
 * Acceptation d'un devis dans l'espace client (ADR 089) : une case
 * « J'accepte ce devis » et le nom de la personne, horodatés par la base. Le
 * résumé des erreurs en tête, les erreurs en ligne à côté de chaque champ.
 * Cibles de 44 px au téléphone.
 */
export function AcceptanceForm({ proposalId, defaultName }: { proposalId: string; defaultName: string }) {
  const [state, formAction, pending] = useActionState<AcceptanceState, FormData>(acceptProposalAction, null)
  const errors = state?.fieldErrors
  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <ErrorSummary errors={errors} labels={labels} message={state?.error} />
      <input type="hidden" name="proposalId" value={proposalId} />

      <div className="flex flex-col gap-1">
        <div className="flex min-h-11 items-start gap-3">
          <input
            id="accepte"
            name="accepte"
            type="checkbox"
            value="oui"
            aria-invalid={errors?.accepte ? true : undefined}
            aria-describedby={errors?.accepte ? 'accepte-erreur' : 'accepte-aide'}
            className="mt-0.5 size-5 shrink-0 accent-primary"
          />
          <div>
            <label htmlFor="accepte" className="text-sm font-medium text-foreground">
              {labels.accepte}
            </label>
            <p id="accepte-aide" className="text-sm text-muted-foreground">
              Vous acceptez les prestations, les prix et les conditions ci-dessus. Votre demande est alors confirmée.
            </p>
          </div>
        </div>
        {errors?.accepte && (
          <p id="accepte-erreur" role="alert" className="text-sm text-destructive">
            {errors.accepte}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="nom" className="text-sm font-medium text-foreground">
          {labels.nom}
        </label>
        <input
          id="nom"
          name="nom"
          type="text"
          autoComplete="name"
          maxLength={ACCEPTANCE_NAME_MAX}
          defaultValue={state?.values?.nom ?? defaultName}
          aria-invalid={errors?.nom ? true : undefined}
          aria-describedby={errors?.nom ? 'nom-erreur' : undefined}
          className="min-h-11 w-full max-w-md rounded-sm border border-border px-3 py-2 text-base focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        />
        {errors?.nom && (
          <p id="nom-erreur" role="alert" className="text-sm text-destructive">
            {errors.nom}
          </p>
        )}
      </div>

      <button
        type="submit"
        disabled={pending}
        className="press inline-flex min-h-11 items-center justify-center self-start rounded-md bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition-colors duration-150 ease-out hover:bg-primary-hover disabled:opacity-70"
      >
        {pending ? 'Enregistrement de votre accord…' : 'Accepter le devis'}
      </button>
    </form>
  )
}
