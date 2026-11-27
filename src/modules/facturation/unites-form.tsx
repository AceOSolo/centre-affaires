'use client'

import { saveTimeUnitsAction } from './parametres-actions.ts'
import { SettingsSection, TextAreaField, TextField } from './parametres-form.tsx'
import { timeUnits } from './unites.ts'

/**
 * Réglage des unités de temps (ADR 088) : durée de la demi-journée, seuils de
 * passage, tolérance, phrase de chaque unité pour le client. Les durées se
 * saisissent comme on les dit : « 4 h », « 4 h 30 ».
 */
export function TimeUnitsForm({
  values,
  defaultPhrases,
}: {
  values: Record<string, string>
  /** Phrase appliquée quand le champ reste vide. */
  defaultPhrases: Record<string, string>
}) {
  return (
    <SettingsSection
      id="unites"
      title="Régler les unités"
      description={
        <>
          Un changement vaut pour les devis à venir : une réservation déjà chiffrée garde son
          montant. Vérifiez le résultat dans le simulateur de la page Tarifs.
        </>
      }
      action={saveTimeUnitsAction}
      values={values}
      submitLabel="Enregistrer les unités"
    >
      {(context) => (
        <>
          <fieldset className="flex flex-col gap-3">
            <legend className="text-sm font-semibold">Seuils de passage, pour une réservation sur un jour</legend>
            <p className="max-w-[70ch] text-sm text-muted-foreground">
              Exemple : « à l’heure jusqu’à 2 h », « demi-journée jusqu’à 4 h » : 4 h pile est une
              demi-journée, 4 h 01 une journée. Laissez les deux vides pour retenir l’unité la moins
              chère de la grille.
            </p>
            <div className="grid gap-4 sm:grid-cols-3">
              <TextField
                name="halfDayFromMinutes"
                context={context}
                optional
                hint="Au-delà : une demi-journée. Exemple : 2 h"
              />
              <TextField
                name="dayFromMinutes"
                context={context}
                optional
                hint="Au-delà : une journée, quelle que soit la fin. Exemple : 4 h"
              />
            </div>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField
              name="halfDayMinutes"
              context={context}
              hint="Le créneau vendu le matin ou l’après-midi. Sans seuils, chaque tranche entamée est due."
            />
            <TextField
              name="startedUnitToleranceMinutes"
              context={context}
              inputMode="numeric"
              suffix="min"
              hint="0 : dès la première minute au-delà, l’unité suivante est due. 10 : 4 h 10 reste sous un seuil de 4 h."
            />
          </div>
          <fieldset className="flex flex-col gap-3">
            <legend className="text-sm font-semibold">Phrases pour le client</legend>
            <p className="max-w-[70ch] text-sm text-muted-foreground">
              Affichées sous les tarifs de l’annonce. Un champ vide garde la phrase par défaut.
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
          </fieldset>
        </>
      )}
    </SettingsSection>
  )
}
