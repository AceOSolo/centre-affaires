'use client'

import { useActionState } from 'react'

import { ErrorSummary } from '../../components/ui/error-summary.tsx'
import { saveRoomCapacitiesAction, saveRoomLayoutsAction, type CapacitiesFormState } from './capacites-actions.ts'
import { capacityFieldName, ROOM_CAPACITY_MAX, ROOM_LAYOUT_LABEL_MAX, type RoomLayout } from './capacites.ts'

const inputClass =
  'min-h-9 rounded-sm border border-border bg-white px-3 py-1.5 text-sm transition-colors duration-150 ease-out focus:border-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-invalid:border-destructive'
const buttonClass =
  'rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors duration-150 ease-out hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50'

function Outcome({ pending, state, label }: { pending: boolean; state: CapacitiesFormState; label: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? 'Enregistrement…' : label}
      </button>
      <p aria-live="polite" className="text-sm empty:hidden">
        {pending && <span className="sr-only">Enregistrement en cours.</span>}
        {!pending && state?.ok && <span className="text-primary">{state.ok}</span>}
        {!pending && state?.error && !state.fieldErrors && <span role="alert" className="text-destructive">{state.error}</span>}
      </p>
    </div>
  )
}

/**
 * Configurations des salles du centre (ADR 087), dans Réglages : renommer
 * (la clé ne change pas, les capacités saisies suivent), retirer, ajouter.
 */
export function RoomLayoutsForm({ layouts }: { layouts: readonly RoomLayout[] }) {
  const [state, formAction, pending] = useActionState<CapacitiesFormState, FormData>(saveRoomLayoutsAction, null)
  return (
    <form action={formAction} className="flex flex-col gap-4">
      <input type="hidden" name="count" value={layouts.length} />
      <div className="overflow-x-auto rounded-lg border border-border bg-white">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Configurations proposées au client, dans l’ordre du formulaire</caption>
          <thead className="border-b border-border bg-muted text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-2">Nom</th>
              <th scope="col" className="px-4 py-2">Retirer</th>
            </tr>
          </thead>
          <tbody>
            {layouts.map((layout, index) => (
              <tr key={layout.key} className="border-b border-border last:border-0">
                <td className="px-4 py-2">
                  <input type="hidden" name={`layout.${index}.key`} value={layout.key} />
                  <label htmlFor={`layout-${index}`} className="sr-only">Nom de la configuration {index + 1}</label>
                  <input id={`layout-${index}`} name={`layout.${index}.label`} defaultValue={layout.label} required maxLength={ROOM_LAYOUT_LABEL_MAX} className={`${inputClass} w-full max-w-sm`} />
                </td>
                <td className="px-4 py-2">
                  <label className="inline-flex min-h-9 cursor-pointer items-center gap-2">
                    <input type="checkbox" name={`layout.${index}.remove`} className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" />
                    <span>Retirer<span className="sr-only"> « {layout.label} »</span></span>
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <label htmlFor="layout-new" className="block text-sm font-medium">Ajouter une configuration</label>
        <input id="layout-new" name="layout.new" maxLength={ROOM_LAYOUT_LABEL_MAX} aria-describedby="layout-new-aide" className={`${inputClass} mt-1 w-full max-w-sm`} />
        <p id="layout-new-aide" className="mt-1 text-xs text-muted-foreground">Cabaret, en classe… Laissez vide pour n’en ajouter aucune.</p>
      </div>
      <Outcome pending={pending} state={state} label="Enregistrer les configurations" />
    </form>
  )
}

/**
 * Capacités d'une salle par configuration, sur sa fiche (ADR 087). Une
 * configuration laissée vide n'est pas proposée pour cette salle ; tout vide,
 * la capacité générale vaut pour « Réunion ».
 */
export function RoomCapacitiesForm({ resourceId, layouts, capacities }: {
  resourceId: string
  layouts: readonly RoomLayout[]
  /** Capacités saisies sur la fiche, sans le repli sur la capacité générale. */
  capacities: Record<string, number>
}) {
  const [state, formAction, pending] = useActionState<CapacitiesFormState, FormData>(saveRoomCapacitiesAction, null)
  const errors = state?.fieldErrors
  const labels = Object.fromEntries(layouts.map((layout) => [capacityFieldName(layout.key), `Capacité — ${layout.label}`]))
  return (
    <form action={formAction} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="id" value={resourceId} />
      {errors && <ErrorSummary errors={errors} labels={labels} />}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {layouts.map((layout) => {
          const name = capacityFieldName(layout.key)
          const error = errors?.[name]
          return (
            <div key={layout.key}>
              <label htmlFor={name} className="block text-sm font-medium">{layout.label}</label>
              <div className="mt-1 flex items-center gap-2">
                <input id={name} name={name} type="number" inputMode="numeric" min={1} max={ROOM_CAPACITY_MAX} defaultValue={capacities[layout.key] ?? ''} aria-invalid={error ? true : undefined} aria-describedby={error ? `${name}-error` : undefined} className={`${inputClass} w-24 tabular`} />
                <span className="text-sm text-muted-foreground">personnes</span>
              </div>
              {error && <p id={`${name}-error`} role="alert" className="mt-1 text-sm text-destructive">{error}</p>}
            </div>
          )
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Vide : la salle n’est pas proposée dans cette configuration. Si aucune capacité n’est saisie, la capacité générale
        de la fiche vaut pour « Réunion ». Le client choisit d’abord son nombre de personnes, la configuration et ses
        équipements (ceux de la fiche) ; seules les salles qui conviennent lui sont proposées. Les configurations se règlent
        dans Réglages &gt; Salles.
      </p>
      <Outcome pending={pending} state={state} label="Enregistrer les capacités" />
    </form>
  )
}
