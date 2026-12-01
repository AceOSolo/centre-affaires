import { timeUnitNames, timeUnits, unitDurationText, unitPhrase, unitWhenText, passageRuleLines, type TimeUnit, type UnitRules } from './unites.ts'

/** La règle de passage d'une unité à l'autre, en toutes lettres, telle qu'enregistrée. */
export function PassageRule({ rules }: { rules: UnitRules }) {
  return (
    <div className="rounded-md bg-accent/10 px-4 py-3 text-sm">
      <p className="font-medium">Règle de passage d’une unité à l’autre</p>
      <ul className="mt-1 list-disc pl-5">
        {passageRuleLines(rules).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Les unités de temps du centre, en clair (ADR 088) : durée, moment où elle
 * s'applique, tarif de la grille par défaut, phrase montrée au client, et la
 * règle de passage d'une unité à l'autre au-dessus.
 */
export function TimeUnitsTable({
  rules,
  prices,
}: {
  rules: UnitRules
  /** Prix de la grille par défaut en vigueur, par unité : « Salle 25,00 € ». */
  prices: Record<TimeUnit, string[]>
}) {
  return (
    <div className="flex flex-col gap-4">
      <PassageRule rules={rules} />
      <div className="overflow-x-auto rounded-lg border border-border bg-white">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Unités de temps du centre</caption>
          <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">Unité</th>
              <th scope="col" className="px-4 py-3 font-medium">Durée</th>
              <th scope="col" className="px-4 py-3 font-medium">Quand elle s’applique</th>
              <th scope="col" className="px-4 py-3 font-medium">Tarif (grille par défaut)</th>
              <th scope="col" className="px-4 py-3 font-medium">Phrase pour le client</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border align-top">
            {timeUnits.map((unit) => (
              <tr key={unit}>
                <th scope="row" className="px-4 py-3 font-medium">{timeUnitNames[unit]}</th>
                <td className="whitespace-nowrap px-4 py-3 tabular">{unitDurationText(unit, rules)}</td>
                <td className="max-w-[36ch] px-4 py-3 text-muted-foreground">{unitWhenText(unit, rules)}</td>
                <td className="px-4 py-3 tabular">
                  {prices[unit].length > 0 ? (
                    <ul>
                      {prices[unit].map((price) => (
                        <li key={price} className="whitespace-nowrap">{price}</li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-muted-foreground">Aucun prix</span>
                  )}
                </td>
                <td className="max-w-[40ch] px-4 py-3 text-muted-foreground">
                  {unitPhrase(unit, rules)}
                  {!rules.rateUnitPhrases?.[unit] && <span className="block text-xs">Phrase par défaut</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
