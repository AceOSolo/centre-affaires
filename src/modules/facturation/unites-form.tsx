'use client'

import type { ReactNode } from 'react'

import { saveTimeUnitsAction } from './parametres-actions.ts'
import {
  describedBy,
  fieldClass,
  FieldError,
  SettingsSection,
  TextAreaField,
  TextField,
  type FieldContext,
} from './parametres-form.tsx'
import {
  rareUnitFields,
  timeUnitNames,
  timeUnits,
  unitDurationText,
  unitRowFields,
  unitRowNote,
  type TimeUnit,
} from './unites.ts'

/** Ce que dit, sur sa ligne, le champ de seuil de chaque unité. */
const nextUnitLabels: Record<string, string> = {
  halfDayFromMinutes: 'Passe à la demi-journée au-delà de',
  dayFromMinutes: 'Passe à la journée au-delà de',
}

/**
 * Réglage des unités de temps, une ligne par unité (ADR 088, ADR 097) : sa
 * durée et le seuil au-delà duquel on passe à la suivante, en phrases. La
 * tolérance et les phrases pour le client, rarement touchées, sont repliées
 * sous « Plus d'options ». Les durées se saisissent comme on les dit : « 4 h ».
 */
export function TimeUnitsForm({
  values,
  defaultPhrases,
  prices,
}: {
  values: Record<string, string>
  /** Phrase appliquée quand le champ reste vide. */
  defaultPhrases: Record<string, string>
  /** Prix de la grille par défaut en vigueur, par unité : « Salle 25,00 € ». */
  prices: Record<TimeUnit, string[]>
}) {
  return (
    <SettingsSection
      id="unites"
      title="Vos unités"
      description={
        <>
          Exemple : « une demi-journée dure 4 h ; au-delà de 4 h, on passe à la journée ». Laissez
          les deux « au-delà de » vides pour que la grille retienne, sur un jour, l’unité la moins
          chère. Un changement vaut pour les devis à venir.
        </>
      }
      action={saveTimeUnitsAction}
      values={values}
      submitLabel="Enregistrer les unités"
    >
      {(context) => (
        <>
          <ul className="divide-y divide-border rounded-md border border-border">
            {timeUnits.map((unit) => (
              <UnitRow key={unit} unit={unit} context={context} prices={prices[unit]} />
            ))}
          </ul>
          <details
            open={rareUnitFields.some((name) => context.error(name)) || undefined}
            className="rounded-md border border-border px-4 py-2"
          >
            <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              Plus d’options : tolérance, phrases pour le client
            </summary>
            <div className="mt-3 flex flex-col gap-4 pb-2">
              <TextField
                name="startedUnitToleranceMinutes"
                context={context}
                inputMode="numeric"
                suffix="min"
                className="max-w-xs"
                hint="Minutes non comptées au-delà d’un seuil. 10 : 4 h 10 reste sous un seuil de 4 h."
              />
              <p className="max-w-[70ch] text-sm text-muted-foreground">
                Phrases affichées sous les tarifs de l’annonce. Un champ vide garde la phrase par
                défaut.
              </p>
              {timeUnits.map((unit) => (
                <TextAreaField
                  key={unit}
                  name={`phrase_${unit}`}
                  context={context}
                  optional
                  hint={`Par défaut : « ${defaultPhrases[unit]} »`}
                />
              ))}
            </div>
          </details>
        </>
      )}
    </SettingsSection>
  )
}

/** Une unité : son nom et ses prix, sa durée, le passage à l'unité suivante. */
function UnitRow({ unit, context, prices }: { unit: TimeUnit; context: FieldContext; prices: string[] }) {
  const { duration, next } = unitRowFields[unit]
  const name = timeUnitNames[unit]
  return (
    <li className="grid gap-x-6 gap-y-2 px-4 py-3 text-sm sm:grid-cols-[12rem_12rem_1fr] sm:items-start">
      <div>
        <p className="font-medium">{name}</p>
        <p className="text-xs text-muted-foreground tabular">
          {prices.length > 0 ? prices.join(' · ') : 'Aucun prix dans la grille par défaut'}
        </p>
      </div>
      {duration ? (
        <InlineField name={duration} context={context} label="Dure" unitName={name} />
      ) : (
        <p className="py-2">
          <span className="text-muted-foreground">Dure </span>
          <span className="tabular">{lowerFirst(unitDurationText(unit, { halfDayMinutes: 0, startedUnitToleranceMinutes: 0 }))}</span>
        </p>
      )}
      {next ? (
        <InlineField name={next} context={context} label={nextUnitLabels[next]} unitName={name} hint="Vide : l’unité la moins chère." />
      ) : (
        <p className="py-2 text-muted-foreground">{unitRowNote(unit)}</p>
      )}
    </li>
  )
}

function lowerFirst(text: string) {
  return text.charAt(0).toLocaleLowerCase('fr-FR') + text.slice(1)
}

/** Champ de durée dans la phrase de sa ligne : « Dure [4 h] ». */
function InlineField({
  name,
  context,
  label,
  unitName,
  hint,
}: {
  name: string
  context: FieldContext
  label: ReactNode
  /** Annoncé avant le libellé, que la ligne rend évident à l'œil. */
  unitName: string
  hint?: string
}) {
  const error = context.error(name)
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={name} className="text-muted-foreground">
          <span className="sr-only">{unitName} : </span>
          {label}
        </label>
        <input
          id={name}
          name={name}
          defaultValue={context.value(name)}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(name, error, hint)}
          className={`${fieldClass} w-24 tabular`}
        />
      </div>
      {hint && (
        <p id={`${name}-hint`} className="mt-1 text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      <FieldError name={name} error={error} />
    </div>
  )
}
