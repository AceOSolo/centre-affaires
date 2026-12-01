'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, type ReactNode } from 'react'

import { formatCalendarDate } from '../../lib/dates.ts'
import { dayInRange, needsCalendar, quickDays } from './jours-proposes.ts'

/**
 * Choix d'un jour, le même pour le jour du début et le jour de fin de tous les
 * formulaires de réservation (ADR 095) : les six premiers jours permis d'un
 * geste — de grandes pastilles, faites pour le doigt —, puis « Autre date »,
 * le calendrier du téléphone, pour aller plus loin.
 *
 * Deux usages : `onChange` (le formulaire garde le jour) ou `hrefTemplate`
 * (le jour est dans l'adresse de la page : les pastilles sont des liens, où
 * `DAY_PLACEHOLDER` est remplacé par le jour).
 *
 * Au clavier, un jour se tape chiffre par chiffre (l'année passe par 0002,
 * 0020…) : seul un jour complet et dans les bornes est retenu.
 */

export const DAY_PLACEHOLDER = '__jour__'

const weekdayFormat = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', timeZone: 'UTC' })
const dayFormat = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const focusClass = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary'
const chipClass = (on: boolean) =>
  `flex min-h-14 flex-col items-center justify-center rounded-md border px-2 text-sm font-medium transition-colors duration-150 ease-out ${focusClass} ${
    on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-white text-foreground hover:border-primary'
  }`

export function DayChoice({
  id,
  legend,
  legendClass,
  min,
  max,
  value,
  onChange,
  hrefTemplate,
  fieldClass,
  hint,
  error,
  disabled,
}: {
  /** Identifiant du calendrier (ou de la première pastille sans calendrier) : la cible du résumé des erreurs. */
  id: string
  legend: ReactNode
  legendClass: string
  min: string
  max: string
  value: string
  onChange?: (day: string) => void
  hrefTemplate?: string
  fieldClass: string
  hint?: string
  error?: string
  disabled?: boolean
}) {
  const router = useRouter()
  const [typed, setTyped] = useState(value)
  const [seen, setSeen] = useState(value)
  if (value !== seen) {
    setSeen(value)
    setTyped(value)
  }

  const days = quickDays(min, max)
  const calendar = needsCalendar(min, max)
  const hrefOf = (day: string) => (hrefTemplate ?? '').replace(DAY_PLACEHOLDER, day)
  const choose = (day: string) => {
    if (day === value) return
    if (onChange) onChange(day)
    else router.push(hrefOf(day), { scroll: false })
  }
  const outOfRange = Boolean(typed) && /^\d{4}-/.test(typed) && !typed.startsWith('0') && !dayInRange(typed, min, max)
  const describedBy =
    [hint ? `${id}-hint` : undefined, error ? `${id}-error` : undefined, outOfRange ? `${id}-bornes` : undefined]
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <fieldset disabled={disabled} aria-describedby={calendar ? undefined : describedBy} className="min-w-0 disabled:opacity-50">
      <legend className={legendClass}>{legend}</legend>
      <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-6">
        {days.map((day, index) => {
          const at = new Date(`${day}T12:00:00Z`)
          const on = day === value
          const content = (
            <>
              <span className="text-xs capitalize opacity-80">{weekdayFormat.format(at)}</span>
              <span className="tabular">{dayFormat.format(at)}</span>
            </>
          )
          const chipId = !calendar && index === 0 ? id : undefined
          return hrefTemplate ? (
            <Link key={day} id={chipId} href={hrefOf(day)} scroll={false} aria-current={on ? 'date' : undefined} className={chipClass(on)}>
              {content}
            </Link>
          ) : (
            <button key={day} id={chipId} type="button" aria-pressed={on} onClick={() => choose(day)} className={chipClass(on)}>
              {content}
            </button>
          )
        })}
      </div>
      {calendar && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <label htmlFor={id} className="text-sm text-muted-foreground">
            Autre date
          </label>
          <input
            id={id}
            type="date"
            min={min}
            max={max}
            value={typed}
            aria-invalid={error || outOfRange ? true : undefined}
            aria-describedby={describedBy}
            onChange={(event) => {
              const next = event.target.value
              setTyped(next)
              if (dayInRange(next, min, max)) choose(next)
            }}
            className={`${fieldClass} min-w-0 tabular sm:max-w-56`}
          />
        </div>
      )}
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {outOfRange && (
        <p id={`${id}-bornes`} aria-live="polite" className="mt-1 text-sm text-destructive">
          Choisissez un jour entre le {formatCalendarDate(min)} et le {formatCalendarDate(max)}.
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-sm text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  )
}
