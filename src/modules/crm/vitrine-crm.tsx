import Image from 'next/image'

import { CheckIcon, CircleDashedIcon, ClockIcon, ExternalLinkIcon, PlugIcon } from '../../components/ui/icons.tsx'
import type { CrmConnectorId } from './connecteurs.ts'
import { crmLogoPath, crmShowcase, type CrmShowcaseState } from './vitrine.ts'

/**
 * Vitrine des CRM (ADR 098, 102), en tête de « Connexion au CRM ». Une carte
 * par CRM : logo du dépôt (décoratif, le nom est écrit à côté), une phrase, un
 * état lisible par le texte et l'icône. Le CRM du centre mène à sa
 * configuration, plus bas sur la page ; un autre se choisit (la configuration
 * s'ouvre sur lui) et a un lien vers la page officielle où l'on crée sa clé.
 */

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const button = `inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium transition-colors duration-150 ease-out ${focus}`
const badge = 'inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-sm font-medium'

export function CrmShowcase({
  state,
  current,
  configureHref,
}: {
  /** L'état du CRM du centre. */
  state: CrmShowcaseState
  /** Le CRM réglé pour le centre. */
  current: CrmConnectorId
  /** Ancre de la configuration, plus bas sur la page. */
  configureHref: string
}) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {crmShowcase.map((entry) => {
        const isCurrent = entry.connector === current
        return (
          <li key={entry.id} className="flex flex-col gap-3 rounded-lg border border-border bg-white p-4">
            <div className="flex items-center gap-3">
              <Image src={crmLogoPath(entry)} alt="" width={40} height={40} className="size-10 shrink-0" />
              <div className="min-w-0">
                <h3 className="text-base font-semibold leading-tight">{entry.label}</h3>
                {isCurrent ? (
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
                ) : entry.connector ? (
                  <span className={`${badge} mt-1 border border-border text-foreground`}>
                    <PlugIcon size={20} />
                    Disponible
                  </span>
                ) : (
                  <span className={`${badge} mt-1 bg-muted text-foreground`}>
                    <ClockIcon size={20} />
                    Bientôt disponible
                  </span>
                )}
              </div>
            </div>
            <p className="text-sm text-muted-foreground">{entry.summary}</p>
            {isCurrent && <p className="text-sm text-foreground">{state.detail}</p>}
            <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
              {isCurrent ? (
                <a href={configureHref} className={`${button} bg-primary text-white hover:bg-primary-hover`}>
                  Configurer
                  <span className="sr-only"> {entry.label}</span>
                </a>
              ) : entry.connector ? (
                <a
                  href={`?crm=${entry.connector}${configureHref}`}
                  className={`${button} border border-primary bg-white text-primary hover:bg-muted`}
                >
                  Choisir
                  <span className="sr-only"> {entry.label}</span>
                </a>
              ) : null}
              {!isCurrent && entry.keyPageUrl && (
                <a
                  href={entry.keyPageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`inline-flex items-center gap-1 rounded-sm px-1 py-1 text-sm text-primary underline-offset-2 hover:underline ${focus}`}
                >
                  Créer sa clé
                  <ExternalLinkIcon size={20} />
                  <span className="sr-only"> chez {entry.label} (site officiel, nouvel onglet)</span>
                </a>
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
