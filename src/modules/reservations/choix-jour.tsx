'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { ChevronLeftIcon, ChevronRightIcon } from '../../components/ui/icons.tsx'
import { addDaysToIsoDate, addMonthsToIsoMonth } from '../../lib/dates.ts'
import {
  dayInRange,
  monthWeeks,
  needsCalendar,
  quickDays,
  unavailabilityLabels,
  type UnavailableDays,
} from './jours-proposes.ts'

/**
 * Choix d'un jour, le même pour le jour du début et le jour de fin de tous les
 * formulaires de réservation (ADR 095) : les six premiers jours permis d'un
 * geste — de grandes pastilles, faites pour le doigt —, puis « Autre date »,
 * un calendrier du mois, pour aller plus loin.
 *
 * Deux usages : `onChange` (le formulaire garde le jour) ou `hrefTemplate`
 * (le jour est dans l'adresse de la page : les pastilles sont des liens, où
 * `DAY_PLACEHOLDER` est remplacé par le jour).
 *
 * Les jours indisponibles (`unavailable`, recette du 11/12) ne se proposent
 * pas : les pastilles les sautent, le calendrier les barre et les grise, leur
 * raison (« fermé », « complet ») dite aux lecteurs d'écran et au survol. Le
 * calendrier remplace le champ date du navigateur, qui ne sait pas griser un
 * jour. Au clavier : les flèches d'un jour ou d'une semaine à l'autre, Page
 * précédente et Page suivante d'un mois à l'autre.
 */

export const DAY_PLACEHOLDER = '__jour__'

const weekdayFormat = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', timeZone: 'UTC' })
const dayFormat = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const fullDayFormat = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
const shortFullDayFormat = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const limitFormat = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const monthFormat = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const atNoon = (day: string) => new Date(`${day}T12:00:00Z`)
const weekdays = [
  ['lun.', 'lundi'],
  ['mar.', 'mardi'],
  ['mer.', 'mercredi'],
  ['jeu.', 'jeudi'],
  ['ven.', 'vendredi'],
  ['sam.', 'samedi'],
  ['dim.', 'dimanche'],
] as const

/** « Demandes jusqu’au 10 mars 2027. » : la date limite du centre (`booking_horizon_days`), en clair. */
export function untilHint(max: string): string {
  return `Demandes jusqu’au ${limitFormat.format(atNoon(max))}.`
}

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
  hint,
  error,
  disabled,
  unavailable,
}: {
  /** Identifiant du bouton « Autre date » (ou de la première pastille sans calendrier) : la cible du résumé des erreurs. */
  id: string
  legend: ReactNode
  legendClass: string
  min: string
  max: string
  value: string
  onChange?: (day: string) => void
  hrefTemplate?: string
  /** Conservé pour les appelants ; le calendrier n'a plus de champ à habiller. */
  fieldClass?: string
  hint?: string
  error?: string
  disabled?: boolean
  /** Jours fermés ou complets ; absent tant qu'ils ne sont pas lus : tous les jours se proposent. */
  unavailable?: UnavailableDays
}) {
  const router = useRouter()
  const days = quickDays(min, max, undefined, unavailable)
  const calendar = needsCalendar(min, max, undefined, unavailable)
  const elsewhere = Boolean(value) && dayInRange(value, min, max) && !days.includes(value)
  const [open, setOpen] = useState(elsewhere)
  const hrefOf = (day: string) => (hrefTemplate ?? '').replace(DAY_PLACEHOLDER, day)
  const choose = (day: string) => {
    if (day === value) return
    if (onChange) onChange(day)
    else router.push(hrefOf(day), { scroll: false })
  }
  const nothingFree = Boolean(unavailable) && days.length === 0
  const describedBy =
    [hint ? `${id}-hint` : undefined, error ? `${id}-error` : undefined, nothingFree ? `${id}-aucun` : undefined]
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <fieldset disabled={disabled} aria-describedby={describedBy} className="min-w-0 disabled:opacity-50">
      <legend className={legendClass}>{legend}</legend>
      <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-6">
        {days.map((day, index) => {
          const at = atNoon(day)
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
      {nothingFree && (
        <p id={`${id}-aucun`} className="mt-2 text-sm text-muted-foreground">
          Plus aucun jour libre d’ici au {limitFormat.format(atNoon(max))}.
        </p>
      )}
      {calendar && (
        <div className="mt-3">
          <button
            id={id}
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-calendrier`}
            onClick={() => setOpen((current) => !current)}
            className={`inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm font-medium transition-colors duration-150 ease-out ${focusClass} ${
              elsewhere ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-white text-primary hover:border-primary'
            }`}
          >
            Autre date
            {elsewhere && <span className="tabular">· {shortFullDayFormat.format(atNoon(value))}</span>}
            <ChevronRightIcon size={16} className={`transition-transform duration-150 ease-out motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
          </button>
          {open && (
            <MonthCalendar
              id={`${id}-calendrier`}
              min={min}
              max={max}
              value={value}
              unavailable={unavailable ?? {}}
              onPick={choose}
            />
          )}
        </div>
      )}
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted-foreground">
          {hint}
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

/** Premier jour permis d'un mois : le jour choisi s'il y est, sinon le premier libre, sinon le premier permis. */
function firstFocusable(month: string, min: string, max: string, value: string, unavailable: UnavailableDays): string {
  if (value.startsWith(month) && dayInRange(value, min, max)) return value
  const inRange = monthWeeks(month).flat().filter((day): day is string => Boolean(day) && dayInRange(day ?? '', min, max))
  return inRange.find((day) => !unavailable[day]) ?? inRange[0] ?? min
}

function MonthCalendar({
  id,
  min,
  max,
  value,
  unavailable,
  onPick,
}: {
  id: string
  min: string
  max: string
  value: string
  unavailable: UnavailableDays
  onPick: (day: string) => void
}) {
  const [month, setMonth] = useState((dayInRange(value, min, max) ? value : min).slice(0, 7))
  const [focusDay, setFocusDay] = useState(() => firstFocusable(month, min, max, value, unavailable))
  const moved = useRef(false)
  const tableRef = useRef<HTMLTableElement>(null)

  useEffect(() => {
    if (!moved.current) return
    moved.current = false
    tableRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focusDay}"]`)?.focus()
  }, [focusDay])

  const showMonth = (next: string) => {
    setMonth(next)
    setFocusDay(firstFocusable(next, min, max, value, unavailable))
  }
  const moveTo = (day: string) => {
    const next = day < min ? min : day > max ? max : day
    moved.current = true
    setFocusDay(next)
    setMonth(next.slice(0, 7))
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    if (event.key in steps) moveTo(addDaysToIsoDate(focusDay, steps[event.key]))
    else if (event.key === 'PageUp' || event.key === 'PageDown') {
      const shifted = `${addMonthsToIsoMonth(focusDay.slice(0, 7), event.key === 'PageUp' ? -1 : 1)}-${focusDay.slice(8)}`
      // Le 31 d'un mois de 30 jours : le dernier jour du mois.
      const target = monthWeeks(shifted.slice(0, 7)).flat().filter(Boolean).at(-1) ?? shifted
      moveTo(shifted <= target ? shifted : target)
    } else return
    event.preventDefault()
  }

  const first = min.slice(0, 7)
  const last = max.slice(0, 7)
  const navClass = `flex size-11 items-center justify-center rounded-md text-primary hover:bg-accent/10 disabled:text-muted-foreground disabled:opacity-40 ${focusClass}`

  return (
    <div id={id} className="mt-3 w-full max-w-sm rounded-lg border border-border bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={() => showMonth(addMonthsToIsoMonth(month, -1))} disabled={month <= first} className={navClass}>
          <ChevronLeftIcon size={20} />
          <span className="sr-only">Mois précédent</span>
        </button>
        <p aria-live="polite" className="text-sm font-semibold capitalize text-foreground">
          {monthFormat.format(atNoon(`${month}-01`))}
        </p>
        <button type="button" onClick={() => showMonth(addMonthsToIsoMonth(month, 1))} disabled={month >= last} className={navClass}>
          <ChevronRightIcon size={20} />
          <span className="sr-only">Mois suivant</span>
        </button>
      </div>
      <table ref={tableRef} onKeyDown={onKeyDown} className="mt-2 w-full table-fixed border-collapse text-center text-sm">
        <thead>
          <tr>
            {weekdays.map(([short, long]) => (
              <th key={long} scope="col" abbr={long} className="pb-1 text-xs font-medium text-muted-foreground">
                {short}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {monthWeeks(month).map((week, row) => (
            <tr key={row}>
              {week.map((day, column) => {
                if (!day) return <td key={column} />
                const number = Number(day.slice(8))
                if (!dayInRange(day, min, max)) {
                  return (
                    <td key={day} className="p-0.5">
                      <span className="flex size-11 items-center justify-center text-muted-foreground/60 tabular">{number}</span>
                    </td>
                  )
                }
                const reason = unavailable[day]
                const on = day === value
                const label = `${fullDayFormat.format(atNoon(day))}${reason ? `, ${unavailabilityLabels[reason]}` : ''}`
                return (
                  <td key={day} className="p-0.5">
                    <button
                      type="button"
                      data-day={day}
                      tabIndex={day === focusDay ? 0 : -1}
                      aria-label={label}
                      aria-pressed={reason ? undefined : on}
                      aria-disabled={reason ? true : undefined}
                      title={reason ? unavailabilityLabels[reason] : undefined}
                      onClick={() => {
                        setFocusDay(day)
                        if (!reason) onPick(day)
                      }}
                      className={`mx-auto flex size-11 items-center justify-center rounded-md tabular transition-colors duration-150 ease-out ${focusClass} ${
                        reason
                          ? 'cursor-not-allowed bg-muted text-muted-foreground line-through'
                          : on
                            ? 'bg-primary font-semibold text-primary-foreground'
                            : 'text-foreground hover:bg-accent/10'
                      }`}
                    >
                      {number}
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {Object.keys(unavailable).some((day) => day.startsWith(month)) && (
        <p className="mt-2 text-xs text-muted-foreground">Jours barrés : fermés ou complets.</p>
      )}
    </div>
  )
}
