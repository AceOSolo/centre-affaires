'use client'

import { useActionState, useState } from 'react'

import { saveAlertSettingsAction, type AlertSettingsState } from './alertes-actions.ts'

type Member = { id: string; name: string; roleLabel: string }
type TypeRow = {
  type: string
  label: string
  configured: boolean
  memberIds: string[]
  /** « Reçoit aujourd'hui : Pat, Sam — par défaut, les exploitants » (ADR 107). */
  today: string
}

/**
 * Qui reçoit quelles demandes (ADR 090) : un vrai tableau, une ligne par type
 * de demande, une colonne par membre de l'équipe. Les cases sont tenues par
 * l'écran : un refus ne les remet pas à zéro.
 */
export function AlertSettingsForm({ members, types }: { members: Member[]; types: TypeRow[] }) {
  const [state, formAction, pending] = useActionState<AlertSettingsState, FormData>(saveAlertSettingsAction, null)
  const [checked, setChecked] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(types.map((row) => [row.type, row.memberIds])),
  )

  const toggle = (type: string, memberId: string, on: boolean) =>
    setChecked((current) => ({
      ...current,
      [type]: on ? [...(current[type] ?? []), memberId] : (current[type] ?? []).filter((id) => id !== memberId),
    }))

  return (
    <form action={formAction} className="flex flex-col gap-4">
      {state?.error && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {state.error}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">Membres de l’équipe prévenus, par type de demande</caption>
          <thead>
            <tr className="border-b border-border text-left">
              <th scope="col" className="py-2 pr-4 font-medium">
                Type de demande
              </th>
              {members.map((member) => (
                <th key={member.id} scope="col" className="px-3 py-2 text-center font-medium">
                  <span className="block">{member.name}</span>
                  <span className="block text-xs font-normal text-muted-foreground">{member.roleLabel}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {types.map((row) => {
              const empty = (checked[row.type] ?? []).length === 0
              return (
                <tr key={row.type} className="border-b border-border last:border-b-0 align-top">
                  <th scope="row" className="py-2 pr-4 text-left font-medium">
                    {row.label}
                    <span className="block text-xs font-normal text-muted-foreground">
                      {empty ? 'Personne n’est coché' : row.today}
                    </span>
                  </th>
                  {members.map((member) => (
                    <td key={member.id} className="px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        name={`type:${row.type}`}
                        value={member.id}
                        checked={(checked[row.type] ?? []).includes(member.id)}
                        onChange={(event) => toggle(row.type, member.id, event.target.checked)}
                        aria-label={`${row.label} : ${member.name}`}
                        className="size-5"
                      />
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {pending ? 'Enregistrement…' : 'Enregistrer'}
        </button>
        <p aria-live="polite" className="text-sm text-primary empty:hidden">
          {state?.ok}
        </p>
      </div>
    </form>
  )
}
