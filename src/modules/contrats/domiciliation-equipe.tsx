'use client'

import { useActionState, useId } from 'react'

import {
  remitAgreementAction,
  uploadContractModelAction,
  validateAgreementAction,
  withdrawAgreementAction,
  type ContractActionState,
} from './domiciliation-actions.ts'

/**
 * Formulaires du contrat de domiciliation côté équipe (ADR 091) : déposer le
 * modèle, remettre le contrat, le valider, le retirer. Chacun rend un état :
 * chargement, puis succès (annoncé poliment) ou refus (alerte).
 */

const primary =
  'inline-flex min-h-9 items-center justify-center rounded-xl bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground transition-colors duration-150 ease-out hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60'
const secondary =
  'inline-flex min-h-9 items-center justify-center rounded-xl border border-border bg-white px-4 py-1.5 text-sm font-medium text-foreground transition-colors duration-150 ease-out hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60'
const fileInput =
  'block w-full max-w-md text-sm file:mr-3 file:rounded-lg file:border file:border-border file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

function Outcome({ state, pending }: { state: ContractActionState; pending: boolean }) {
  return (
    <>
      <p aria-live="polite" className="text-sm text-primary empty:hidden">
        {!pending && state?.ok}
      </p>
      {!pending && state?.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
    </>
  )
}

/** Réglages : déposer le modèle de contrat du centre, en PDF. */
export function ContractModelForm({ replacing }: { replacing: boolean }) {
  const [state, formAction, pending] = useActionState<ContractActionState, FormData>(uploadContractModelAction, null)
  const id = useId()
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-fichier`} className="text-sm font-medium">
          {replacing ? 'Nouveau modèle, en PDF' : 'Modèle de contrat, en PDF'}
        </label>
        <input id={`${id}-fichier`} type="file" name="fichier" accept="application/pdf,.pdf" required className={fileInput} />
        <p className="text-sm text-muted-foreground">10 Mo au plus. Les contrats déjà remis gardent leur version.</p>
      </div>
      <button type="submit" disabled={pending} className={`${primary} self-start`}>
        {pending ? 'Dépôt…' : replacing ? 'Remplacer le modèle' : 'Déposer le modèle'}
      </button>
      <Outcome state={state} pending={pending} />
    </form>
  )
}

/**
 * Remettre le contrat au client : le modèle du centre, ou un PDF préparé pour
 * lui (nom de la société, adresse de domiciliation déjà remplis).
 */
export function RemitAgreementForm({ clientId, hasModel }: { clientId: string; hasModel: boolean }) {
  const [state, formAction, pending] = useActionState<ContractActionState, FormData>(remitAgreementAction, null)
  const id = useId()
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="clientId" value={clientId} />
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-fichier`} className="text-sm font-medium">
          {hasModel ? 'PDF propre à ce client (facultatif)' : 'PDF du contrat de ce client'}
        </label>
        <input
          id={`${id}-fichier`}
          type="file"
          name="fichier"
          accept="application/pdf,.pdf"
          required={!hasModel}
          aria-describedby={`${id}-aide`}
          className={fileInput}
        />
        <p id={`${id}-aide`} className="text-sm text-muted-foreground">
          {hasModel
            ? 'Sans fichier, le client reçoit le modèle du centre. Joignez un PDF si son contrat est déjà rempli à son nom.'
            : 'Aucun modèle n’est déposé dans Réglages : joignez le contrat de ce client.'}
        </p>
      </div>
      <button type="submit" disabled={pending} className={`${primary} self-start`}>
        {pending ? 'Remise…' : 'Remettre le contrat au client'}
      </button>
      <Outcome state={state} pending={pending} />
    </form>
  )
}

/** Valider le contrat signé : la domiciliation s'ouvre. */
export function ValidateAgreementForm({ agreementId, disabledReason }: { agreementId: string; disabledReason: string | null }) {
  const [state, formAction, pending] = useActionState<ContractActionState, FormData>(validateAgreementAction, null)
  const id = useId()
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="agreementId" value={agreementId} />
      <button
        type="submit"
        disabled={pending}
        aria-describedby={disabledReason ? `${id}-raison` : undefined}
        className={`${primary} self-start`}
      >
        {pending ? 'Validation…' : 'Valider le contrat et ouvrir la domiciliation'}
      </button>
      {disabledReason && !state && (
        <p id={`${id}-raison`} className="text-sm text-muted-foreground">
          {disabledReason}
        </p>
      )}
      <Outcome state={state} pending={pending} />
    </form>
  )
}

/** Retirer un contrat pas encore validé (erreur, contrat à refaire). */
export function WithdrawAgreementForm({ agreementId }: { agreementId: string }) {
  const [state, formAction, pending] = useActionState<ContractActionState, FormData>(withdrawAgreementAction, null)
  const id = useId()
  return (
    <details className="text-sm">
      <summary className={`${secondary} cursor-pointer list-none`}>Retirer ce contrat…</summary>
      <form action={formAction} className="mt-2 flex max-w-md flex-col gap-2">
        <input type="hidden" name="agreementId" value={agreementId} />
        <label htmlFor={`${id}-motif`} className="text-sm font-medium">
          Motif (facultatif, gardé au dossier)
        </label>
        <textarea
          id={`${id}-motif`}
          name="reason"
          rows={2}
          maxLength={500}
          className="rounded-lg border border-border bg-white px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/40"
        />
        <button type="submit" disabled={pending} className={`${secondary} self-start`}>
          {pending ? 'Retrait…' : 'Retirer le contrat'}
        </button>
        <Outcome state={state} pending={pending} />
      </form>
    </details>
  )
}
