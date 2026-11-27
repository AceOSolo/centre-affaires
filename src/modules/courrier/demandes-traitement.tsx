'use client'

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import { ErrorSummary } from '../../components/ui/error-summary.tsx'
import {
  cancelMailRequestForClientAction,
  completeForwardRequestAction,
  refuseMailRequestAction,
  startMailRequestAction,
  updateForwardShippingAction,
  type RequestActionState,
} from './demandes-actions.ts'
import { SCAN_ACCEPT } from './fichiers.ts'

/**
 * Traitement d'une demande par l'accueil (R21, ADR 037, ADR 079) : valider,
 * faire — réexpédition notée ; la numérisation, elle, se dépose puis se valide
 * (`depots-forms.tsx`) —, refuser avec un motif, annuler à la demande du
 * client. Chaque action rend un état : en cours, puis retour à l'écran de
 * traitement avec une confirmation, ou l'erreur ici même.
 *
 * Les identifiants de champ portent celui de la demande : plusieurs demandes
 * se traitent sur la même page.
 */
const fieldClass =
  'mt-1 w-full rounded-sm border border-border bg-white px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/40 aria-[invalid=true]:border-destructive'
const labelClass = 'block text-sm font-medium text-foreground'
const primaryClass =
  'rounded-md bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-50'
const secondaryClass =
  'rounded-md border border-border bg-white px-4 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50'

/** Bouton d'un formulaire d'action groupée : il dit que l'envoi est en cours. */
export function PendingSubmit({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" disabled={pending} className={secondaryClass}>
      {pending ? pendingLabel : label}
    </button>
  )
}

/**
 * Coche ou décoche toutes les demandes de la file affichée. Les cases sont
 * rattachées au formulaire de l'action groupée par leur attribut `form` : la
 * file garde un formulaire par ligne pour « Valider » sans
 * imbriquer de formulaires.
 */
export function SelectAllRequests({ label, form }: { label: string; form: string }) {
  return (
    <input
      type="checkbox"
      form={form}
      aria-label={label}
      className="size-4 accent-[var(--primary)]"
      onChange={(event) => {
        const { checked, form: owner } = event.currentTarget
        for (const element of Array.from(owner?.elements ?? [])) {
          if (element instanceof HTMLInputElement && element.name === 'ids') element.checked = checked
        }
      }}
    />
  )
}

function Status({ state }: { state: RequestActionState }) {
  return (
    <p aria-live="polite" className="text-sm empty:hidden">
      {state?.error && <span className="text-destructive">{state.error}</span>}
    </p>
  )
}

function FieldError({ id, error }: { id: string; error?: string }) {
  if (!error) return null
  return (
    <p id={`${id}-error`} className="mt-1 text-xs text-destructive">
      {error}
    </p>
  )
}

/** Un bouton, une transition : validation, annulation à la demande du client. */
function OneClick({
  requestId,
  action,
  label,
  pendingLabel,
  ariaLabel,
  primary = false,
}: {
  requestId: string
  action: (previous: RequestActionState, formData: FormData) => Promise<RequestActionState>
  label: string
  pendingLabel: string
  ariaLabel: string
  primary?: boolean
}) {
  const [state, formAction, pending] = useActionState<RequestActionState, FormData>(action, null)
  return (
    <form action={formAction} className="flex flex-col gap-1">
      <input type="hidden" name="id" value={requestId} />
      <button type="submit" disabled={pending} aria-label={ariaLabel} className={primary ? primaryClass : secondaryClass}>
        {pending ? pendingLabel : label}
      </button>
      <Status state={state} />
    </form>
  )
}

/**
 * « Prévenir le client de la prise en charge » (« Valider » jusqu'à la recette
 * du 27/11, ADR 092 ; « Prendre en charge » avant l'ADR 079) : le centre
 * accepte la demande, le client ne l'annule plus et reçoit un avis ; l'écran
 * de traitement s'ouvre ensuite sur ce que la demande demande. Geste
 * secondaire : le geste principal est « Traiter la demande ».
 */
export function StartRequestButton({
  requestId,
  subject,
  primary = false,
}: {
  requestId: string
  subject: string
  primary?: boolean
}) {
  return (
    <OneClick
      requestId={requestId}
      action={startMailRequestAction}
      label="Prévenir le client de la prise en charge"
      pendingLabel="Envoi de l’avis…"
      ariaLabel={`Prévenir le client de la prise en charge — demande de ${subject}`}
      primary={primary}
    />
  )
}

export function CancelForClientButton({ requestId, subject }: { requestId: string; subject: string }) {
  return (
    <OneClick
      requestId={requestId}
      action={cancelMailRequestForClientAction}
      label="Annuler à la demande du client"
      pendingLabel="Annulation…"
      ariaLabel={`Annuler à la demande du client — demande de ${subject}`}
    />
  )
}

/** Refus : le motif est obligatoire et montré au client dans son espace. */
export function RefuseRequestForm({ requestId, subject }: { requestId: string; subject: string }) {
  const [state, formAction, pending] = useActionState<RequestActionState, FormData>(
    refuseMailRequestAction,
    null,
  )
  const id = `refusalReason-${requestId}`
  const error = state?.fieldErrors?.refusalReason
  return (
    <details className="rounded-md border border-border bg-white px-3 py-2" open={Boolean(state?.fieldErrors || state?.error)}>
      <summary className="cursor-pointer text-sm font-medium">Refuser la demande de {subject}</summary>
      <form action={formAction} className="mt-3 flex flex-col gap-3">
        <input type="hidden" name="id" value={requestId} />
        <p className="text-xs text-muted-foreground">Les champs marqués * sont obligatoires.</p>
        <ErrorSummary
          errors={error ? { [id]: error } : undefined}
          labels={{ [id]: 'Motif du refus' }}
          message={state?.error}
        />
        <div>
          <label htmlFor={id} className={labelClass}>
            Motif du refus<span aria-hidden="true"> *</span>
          </label>
          <textarea
            id={id}
            name="refusalReason"
            rows={2}
            maxLength={500}
            required
            aria-required
            defaultValue={state?.values?.refusalReason ?? ''}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
            className={fieldClass}
          />
          <p id={`${id}-hint`} className="mt-1 text-xs text-muted-foreground">
            Le client le lit dans son espace. Il est prévenu par courriel, sans le motif.
          </p>
          <FieldError id={id} error={error} />
        </div>
        <div>
          <button type="submit" disabled={pending} className={secondaryClass}>
            {pending ? 'Refus en cours…' : 'Refuser'}
          </button>
        </div>
      </form>
    </details>
  )
}

const shippingLabels = {
  trackingNumber: 'Numéro de suivi',
  postage: 'Frais d’affranchissement',
  proof: 'Preuve d’envoi',
}

/**
 * Champs d'envoi d'une réexpédition : suivi, frais réels et preuve d'envoi
 * (ADR 092), facultatifs.
 */
function ShippingFields({
  requestId,
  state,
  defaults,
  hasProof = false,
}: {
  requestId: string
  state: RequestActionState
  defaults: { trackingNumber: string; postage: string }
  /** Une preuve est déjà déposée : un nouveau fichier la remplace. */
  hasProof?: boolean
}) {
  const proofId = `proof-${requestId}`
  const errors = state?.fieldErrors ?? {}
  const field = (name: 'trackingNumber' | 'postage', hint: string, inputMode?: 'decimal') => {
    const id = `${name}-${requestId}`
    return (
      <div>
        <label htmlFor={id} className={labelClass}>
          {shippingLabels[name]} <span className="font-normal text-muted-foreground">(facultatif)</span>
        </label>
        <input
          id={id}
          name={name}
          inputMode={inputMode}
          defaultValue={state?.values?.[name] ?? defaults[name]}
          aria-invalid={errors[name] ? true : undefined}
          aria-describedby={`${id}-hint${errors[name] ? ` ${id}-error` : ''}`}
          className={`${fieldClass} ${name === 'postage' ? 'tabular' : ''}`}
        />
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted-foreground">
          {hint}
        </p>
        <FieldError id={id} error={errors[name]} />
      </div>
    )
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {field('trackingNumber', 'Lettre suivie, recommandé ou colis : le client le voit dans son espace.')}
      {field(
        'postage',
        'En euros, par exemple 4,35 ; 0 s’il n’y en a pas. Refacturés tels quels ; tant qu’ils ne sont pas notés, la réexpédition attend pour être facturée.',
        'decimal',
      )}
      <div className="sm:col-span-2">
        <label htmlFor={proofId} className={labelClass}>
          {shippingLabels.proof} <span className="font-normal text-muted-foreground">(facultatif)</span>
        </label>
        <input
          id={proofId}
          name="proof"
          type="file"
          accept={SCAN_ACCEPT}
          aria-invalid={errors.proof ? true : undefined}
          aria-describedby={`${proofId}-hint${errors.proof ? ` ${proofId}-error` : ''}`}
          className="mt-1 block w-full text-sm file:mr-3 file:rounded-md file:border file:border-border file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-muted"
        />
        <p id={`${proofId}-hint`} className="mt-1 text-xs text-muted-foreground">
          Photo ou PDF du bordereau, de la preuve de dépôt : PDF, JPEG ou PNG, 10 Mo au plus. Le client la voit sur la
          fiche du courrier.{hasProof && ' Une preuve est déjà déposée : un nouveau fichier la remplace.'}
        </p>
        <FieldError id={proofId} error={errors.proof} />
      </div>
    </div>
  )
}

/** Les erreurs d'envoi, renommées vers les champs de cette demande pour les liens du résumé. */
const shippingErrors = (requestId: string, state: RequestActionState) =>
  state?.fieldErrors
    ? Object.fromEntries(Object.entries(state.fieldErrors).map(([name, error]) => [`${name}-${requestId}`, error]))
    : undefined
const shippingErrorLabels = (requestId: string) => ({
  [`trackingNumber-${requestId}`]: shippingLabels.trackingNumber,
  [`postage-${requestId}`]: shippingLabels.postage,
  [`proof-${requestId}`]: shippingLabels.proof,
})

/** Réexpédition faite : la date est posée par la base, suivi et frais peuvent attendre. */
export function CompleteForwardForm({ requestId }: { requestId: string }) {
  const [state, formAction, pending] = useActionState<RequestActionState, FormData>(
    completeForwardRequestAction,
    null,
  )
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={requestId} />
      <ErrorSummary errors={shippingErrors(requestId, state)} labels={shippingErrorLabels(requestId)} message={state?.error} />
      <ShippingFields requestId={requestId} state={state} defaults={{ trackingNumber: '', postage: '' }} />
      <div>
        <button type="submit" disabled={pending} className={primaryClass}>
          {pending ? 'Enregistrement…' : 'Marquer réexpédiée'}
        </button>
      </div>
    </form>
  )
}

/** Suivi et frais notés après l'envoi, tant qu'aucune facture ne tient la demande. */
export function ShippingForm({
  requestId,
  trackingNumber,
  postage,
  hasProof,
}: {
  requestId: string
  trackingNumber: string
  postage: string
  hasProof: boolean
}) {
  const [state, formAction, pending] = useActionState<RequestActionState, FormData>(
    updateForwardShippingAction,
    null,
  )
  return (
    <details className="rounded-md border border-border bg-white px-3 py-2" open={Boolean(state?.fieldErrors || state?.error)}>
      <summary className="cursor-pointer text-sm font-medium">Noter le suivi, les frais et la preuve d’envoi</summary>
      <form action={formAction} className="mt-3 flex flex-col gap-3">
        <input type="hidden" name="id" value={requestId} />
        <ErrorSummary errors={shippingErrors(requestId, state)} labels={shippingErrorLabels(requestId)} message={state?.error} />
        <ShippingFields requestId={requestId} state={state} defaults={{ trackingNumber, postage }} hasProof={hasProof} />
        <div>
          <button type="submit" disabled={pending} className={secondaryClass}>
            {pending ? 'Enregistrement…' : 'Enregistrer'}
          </button>
        </div>
      </form>
    </details>
  )
}
