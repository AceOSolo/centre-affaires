'use client'

import type { RefObject } from 'react'

import { FieldLabel } from '../../components/ui/obligatoire.tsx'
import { CRITERIA_FIELDS, ROOM_CAPACITY_MAX, type RoomCriteria, type RoomLayout } from '../ressources/capacites.ts'
import { LICENCE_REFUSAL } from './demande-salle.ts'
import type { Question } from './questionnaires.ts'

/**
 * Ce que le client dit d'abord quand il demande une salle (ADR 087) : combien
 * de personnes, dans quelle configuration, avec quels équipements. Seules les
 * salles qui conviennent lui sont ensuite proposées.
 */
export type CriteriaDraft = { participants: string; layout: string; equipment: string[] }

export const emptyCriteria: CriteriaDraft = { participants: '', layout: '', equipment: [] }

/** Les critères saisis, s'ils sont complets : un nombre entier de personnes et une configuration du centre. */
export function draftCriteria(draft: CriteriaDraft, layouts: readonly RoomLayout[]): RoomCriteria | undefined {
  const participants = Number(draft.participants)
  if (!draft.participants.trim() || !Number.isInteger(participants) || participants < 1 || participants > ROOM_CAPACITY_MAX) return undefined
  if (!layouts.some((layout) => layout.key === draft.layout)) return undefined
  return { participants, layout: draft.layout, equipment: draft.equipment }
}

/** Les critères envoyés avec la demande, présents à toutes les étapes. */
export function CriteriaHiddenFields({ draft }: { draft: CriteriaDraft }) {
  return (
    <>
      <input type="hidden" name={CRITERIA_FIELDS.participants} value={draft.participants} />
      <input type="hidden" name={CRITERIA_FIELDS.layout} value={draft.layout} />
      {draft.equipment.map((item) => <input key={item} type="hidden" name={CRITERIA_FIELDS.equipment} value={item} />)}
    </>
  )
}

export function RoomCriteriaFields({ idPrefix, layouts, options, draft, onChange, errors = {}, fieldClass, chipClass, participantsRef }: {
  idPrefix: string
  layouts: readonly RoomLayout[]
  /** Équipements des salles du centre. */
  options: readonly string[]
  draft: CriteriaDraft
  onChange: (draft: CriteriaDraft) => void
  /** Erreurs par nom de champ (`CRITERIA_FIELDS`). */
  errors?: Record<string, string>
  fieldClass: string
  chipClass: (on: boolean) => string
  participantsRef?: RefObject<HTMLInputElement | null>
}) {
  const id = (name: string) => `${idPrefix}-${name}`
  const error = (field: string, name: string) =>
    errors[field] ? <p id={id(`${name}-error`)} role="alert" className="mt-1.5 text-sm text-destructive">{errors[field]}</p> : null
  return (
    <fieldset className="flex flex-col gap-5">
      <legend className="text-base font-semibold text-foreground">Votre groupe</legend>
      <div>
        <FieldLabel htmlFor={id('personnes')} required className="block text-sm font-medium">Nombre de personnes</FieldLabel>
        <input
          ref={participantsRef}
          id={id('personnes')}
          type="number"
          inputMode="numeric"
          min={1}
          max={ROOM_CAPACITY_MAX}
          required
          aria-required="true"
          value={draft.participants}
          onChange={(event) => onChange({ ...draft, participants: event.target.value })}
          aria-invalid={errors[CRITERIA_FIELDS.participants] ? true : undefined}
          aria-describedby={errors[CRITERIA_FIELDS.participants] ? id('personnes-error') : undefined}
          className={`${fieldClass} mt-2 max-w-40 tabular`}
        />
        {error(CRITERIA_FIELDS.participants, 'personnes')}
      </div>
      <fieldset aria-describedby={errors[CRITERIA_FIELDS.layout] ? id('configuration-error') : undefined}>
        <legend className="text-sm font-medium">
          Configuration<span aria-hidden="true" className="ml-0.5 font-normal text-primary">*</span>
        </legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {layouts.map((layout) => {
            const on = draft.layout === layout.key
            return (
              <label key={layout.key} className="relative inline-flex cursor-pointer">
                <input type="radio" name={id('configuration')} value={layout.key} checked={on} required onChange={() => onChange({ ...draft, layout: layout.key })} className="peer sr-only" />
                <span className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary ${chipClass(on)}`}>{layout.label}</span>
              </label>
            )
          })}
        </div>
        {error(CRITERIA_FIELDS.layout, 'configuration')}
      </fieldset>
      {options.length > 0 && (
        <fieldset>
          <legend className="text-sm font-medium">Équipements nécessaires</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {options.map((option) => {
              const on = draft.equipment.includes(option)
              return (
                <label key={option} className="relative inline-flex cursor-pointer">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => onChange({ ...draft, equipment: on ? draft.equipment.filter((item) => item !== option) : [...draft.equipment, option] })}
                    className="peer sr-only"
                  />
                  <span className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary ${chipClass(on)}`}>{option}</span>
                </label>
              )
            })}
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">Aucun coché : toutes les salles qui accueillent votre groupe.</p>
        </fieldset>
      )}
    </fieldset>
  )
}

/** Courriel à l'accueil, rempli avec la demande, quand aucune salle ne convient en ligne. */
export function roomRequestMailto(email: string, criteria: RoomCriteria, layouts: readonly RoomLayout[], when: string): string {
  const layout = layouts.find((candidate) => candidate.key === criteria.layout)?.label ?? criteria.layout
  const subject = `Demande de salle — ${criteria.participants} personne${criteria.participants > 1 ? 's' : ''}`
  const body = [
    'Bonjour,',
    '',
    `Je cherche une salle pour ${criteria.participants} personne${criteria.participants > 1 ? 's' : ''}, en configuration « ${layout} »${criteria.equipment.length > 0 ? `, avec : ${criteria.equipment.join(', ')}` : ''}${when ? `, ${when}` : ''}.`,
    'Aucune salle ne correspond sur le site : pouvez-vous me proposer une solution ?',
    '',
    'Merci,',
  ].join('\n')
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

/**
 * Aucune salle ne convient (ADR 087) : on le dit, et on propose de réduire
 * les critères ou d'écrire à l'accueil, qui trouve souvent une solution.
 */
export function NoRoomFits({ reason, criteria, layouts, email, phone, when, onEdit, linkClass, buttonClass }: {
  reason: 'criteres' | 'jour'
  criteria: RoomCriteria
  layouts: readonly RoomLayout[]
  email: string
  phone: string
  /** « le mardi 8 décembre » : repris dans le courriel. */
  when: string
  onEdit?: () => void
  linkClass: string
  buttonClass: string
}) {
  return (
    <div role="status" className="rounded-md border border-dashed border-border bg-muted p-5 text-sm">
      <p className="font-medium text-primary">
        {reason === 'criteres'
          ? 'Aucune de nos salles ne correspond à ces critères.'
          : 'Aucune salle qui correspond à vos critères n’est libre ce jour-là.'}
      </p>
      <p className="mt-1 text-muted-foreground">
        {reason === 'criteres'
          ? 'Réduisez le nombre de personnes ou les équipements, choisissez une autre configuration, ou envoyez votre demande à l’accueil.'
          : 'Essayez un autre jour, modifiez vos critères, ou envoyez votre demande à l’accueil.'}
      </p>
      <div className="mt-3 flex flex-wrap gap-3">
        {onEdit && <button type="button" onClick={onEdit} className={buttonClass}>Modifier mes critères</button>}
        {email && <a href={roomRequestMailto(email, criteria, layouts, when)} className={buttonClass}>Envoyer ma demande à l’accueil</a>}
      </div>
      {phone && <p className="mt-3 text-muted-foreground">Ou appelez l’accueil : <a href={`tel:${phone.replace(/\s/g, '')}`} className={linkClass}>{phone}</a></p>}
    </div>
  )
}

/**
 * Le permis du camion, première question (ADR 087) : rien d'autre ne
 * s'affiche avant « oui » ; « non » arrête la demande, avec le contact de
 * l'accueil. Le serveur refait le contrôle.
 */
export function LicenceGate({ question, value, onChange, email, phone, linkClass }: {
  question: Question
  value: string
  onChange: (value: 'oui' | 'non') => void
  email: string
  phone: string
  linkClass: string
}) {
  return (
    <div className="flex flex-col gap-3">
      <fieldset>
        <legend className="text-base font-semibold text-foreground">
          {question.label}<span aria-hidden="true" className="ml-0.5 font-normal text-primary">*</span>
        </legend>
        {question.hint && <p className="mt-1 text-sm text-muted-foreground">{question.hint}</p>}
        <div className="mt-3 flex gap-3">
          {(['oui', 'non'] as const).map((answer) => (
            <label key={answer} className="relative inline-flex cursor-pointer">
              <input type="radio" name="permis-choix" value={answer} checked={value === answer} required onChange={() => onChange(answer)} className="peer sr-only" />
              <span className={`inline-flex min-h-11 min-w-20 items-center justify-center rounded-md border-2 px-4 text-sm font-medium transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary ${value === answer ? 'border-primary bg-primary text-white' : 'border-border bg-white text-foreground hover:border-primary/50'}`}>
                {answer === 'oui' ? 'Oui' : 'Non'}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {value === 'non' && (
        <div role="alert" className="rounded-md border border-border bg-muted p-4 text-sm">
          <p className="font-medium text-primary">{LICENCE_REFUSAL}</p>
          {(phone || email) && (
            <p className="mt-2 text-muted-foreground">
              Une question ? Contactez l’accueil
              {phone && <> au <a href={`tel:${phone.replace(/\s/g, '')}`} className={linkClass}>{phone}</a></>}
              {phone && email && ' ou'}
              {email && <> à <a href={`mailto:${email}`} className={linkClass}>{email}</a></>}.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
