import Image from 'next/image'

import { CheckIcon, CircleDashedIcon, ClockIcon, ExternalLinkIcon } from '../../components/ui/icons.tsx'
import { crmLogoPath, crmShowcase, type CrmShowcaseState } from './vitrine.ts'

/**
 * Vitrine des CRM (ADR 098), en tête de « Connexion au CRM ». Une carte par
 * CRM : logo du dépôt (décoratif, le nom est écrit à côté), une phrase, un
 * état lisible par le texte et l'icône. Dolibarr mène à sa configuration, plus
 * bas sur la page ; les autres à la page officielle où l'on crée sa clé.
 */

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const button = `inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium transition-colors duration-150 ease-out ${focus}`
const badge = 'inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-sm font-medium'

export function CrmShowcase({ state, configureHref }: { state: CrmShowcaseState; configureHref: string }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {crmShowcase.map((entry) => (
        <li key={entry.id} className="flex flex-col gap-3 rounded-lg border border-border bg-white p-4">
          <div className="flex items-center gap-3">
            <Image src={crmLogoPath(entry)} alt="" width={40} height={40} className="size-10 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-base font-semibold leading-tight">{entry.label}</h3>
              {entry.connector ? (
                state.connected ? (
                  <span className={`${badge} mt-1 bg-primary text-white`}>
                    <CheckIcon size={20} />
                    {state.label}
                  </span>
                ) : (
                  <span className={`${badge} mt-1 border border-primary text-primary`}>
                    <CircleDashedIcon size={20} />
                    {state.label}
                  </span>
                )
              ) : (
                <span className={`${badge} mt-1 bg-muted text-foreground`}>
                  <ClockIcon size={20} />
                  Bientôt disponible
                </span>
              )}
            </div>
          </div>
          <p className="text-sm text-muted-foreground">{entry.summary}</p>
          {entry.connector && <p className="text-sm text-foreground">{state.detail}</p>}
          <div className="mt-auto pt-1">
            {entry.connector ? (
              <a href={configureHref} className={`${button} bg-primary text-white hover:bg-primary-hover`}>
                Configurer
                <span className="sr-only"> {entry.label}</span>
              </a>
            ) : entry.keyPageUrl ? (
              <a
                href={entry.keyPageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`${button} border border-border bg-white text-primary hover:bg-muted`}
              >
                Créer sa clé chez {entry.label}
                <ExternalLinkIcon size={20} />
                <span className="sr-only"> (site officiel, nouvel onglet)</span>
              </a>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  )
}
