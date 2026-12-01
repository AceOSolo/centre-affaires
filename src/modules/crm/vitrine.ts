import type { CrmConnectorId } from './connecteurs.ts'
import { crmFlowDefinitions, type CrmFlowId } from './flux.ts'

/**
 * La vitrine des CRM de « Connexion au CRM » (ADR 098) : une carte par CRM
 * courant. Seuls ceux qui ont un connecteur (`catalogue.ts`) se règlent ; les
 * autres sont annoncés « Bientôt disponible », avec un lien vers la page
 * officielle où l'on crée sa clé d'accès. Rien n'est enregistré pour eux.
 *
 * Module pur. Les logos sont des fichiers du dépôt (`public/crm/<id>.svg`) :
 * aucun site tiers n'est appelé à l'affichage. Remplacer une pastille
 * d'initiales par le logo officiel = déposer le fichier SVG sous le même nom.
 */

export type CrmShowcaseEntry = {
  /** Identifiant de la carte, et nom du fichier logo. */
  id: string
  label: string
  /** Une phrase, pour la direction. */
  summary: string
  /** Connecteur du site, s'il existe : la carte mène alors à sa configuration. */
  connector?: CrmConnectorId
  /** Page officielle du CRM où l'on crée sa clé d'accès (nouvel onglet). */
  keyPageUrl?: string
}

const entries: readonly CrmShowcaseEntry[] = [
  {
    id: 'dolibarr',
    label: 'Dolibarr',
    summary: 'ERP et CRM libre : tiers, devis, contrats et facturation du centre.',
    connector: 'dolibarr',
  },
  {
    id: 'axonaut',
    label: 'Axonaut',
    summary: 'Logiciel de gestion français pour TPE : CRM, devis, factures et trésorerie.',
    keyPageUrl: 'https://axonaut.com/api/v2/doc',
  },
  {
    id: 'dynamics-365',
    label: 'Microsoft Dynamics 365',
    summary: 'La suite CRM et ERP de Microsoft, reliée à Microsoft 365.',
    keyPageUrl:
      'https://learn.microsoft.com/power-apps/developer/data-platform/walkthrough-register-app-azure-active-directory',
  },
  {
    id: 'hubspot',
    label: 'HubSpot',
    summary: 'CRM marketing et commercial : contacts, entreprises, transactions.',
    keyPageUrl: 'https://developers.hubspot.com/docs/api/private-apps',
  },
  {
    id: 'odoo',
    label: 'Odoo',
    summary: 'Suite de gestion libre : CRM, ventes, facturation, comptabilité.',
    keyPageUrl: 'https://www.odoo.com/documentation/18.0/developer/reference/external_api.html',
  },
  {
    id: 'pipedrive',
    label: 'Pipedrive',
    summary: 'CRM de suivi des ventes, organisé en pipeline d’affaires.',
    keyPageUrl: 'https://pipedrive.readme.io/docs/how-to-find-the-api-token',
  },
  {
    id: 'salesforce',
    label: 'Salesforce',
    summary: 'Le CRM des grandes équipes commerciales, très paramétrable.',
    keyPageUrl: 'https://help.salesforce.com/s/articleView?id=sf.connected_app_create.htm',
  },
  {
    id: 'sellsy',
    label: 'Sellsy',
    summary: 'CRM et facturation français pour PME : prospects, devis, factures.',
    keyPageUrl: 'https://api.sellsy.com/doc/v2/',
  },
  {
    id: 'zoho-crm',
    label: 'Zoho CRM',
    summary: 'CRM en ligne de la suite Zoho, hébergeable en Europe.',
    keyPageUrl: 'https://api-console.zoho.eu/',
  },
]

/**
 * Ordre d'affichage : les CRM branchables d'abord (Dolibarr), puis les autres
 * par ordre alphabétique — choix par défaut, à confirmer en recette.
 */
export function orderShowcase(list: readonly CrmShowcaseEntry[]): CrmShowcaseEntry[] {
  return [...list].sort((a, b) => {
    if (Boolean(a.connector) !== Boolean(b.connector)) return a.connector ? -1 : 1
    return a.label.localeCompare(b.label, 'fr', { sensitivity: 'base' })
  })
}

export const crmShowcase: readonly CrmShowcaseEntry[] = orderShowcase(entries)

export const crmLogoPath = (entry: CrmShowcaseEntry) => `/crm/${entry.id}.svg`

/** Ce que la carte d'un CRM branchable dit de sa connexion. */
export type CrmShowcaseState = { connected: boolean; label: string; detail: string }

/**
 * Branché = le CRM peut appeler le site : un jeton est réglé dans l'écran, ou
 * l'ancien jeton du serveur est encore posé (`acces.ts`). Le détail dit les
 * flux ouverts parmi ceux que le connecteur sait servir.
 */
export function crmShowcaseState(input: {
  hasToken: boolean
  serverToken: boolean
  enabledFlows: readonly CrmFlowId[]
  availableFlows: readonly CrmFlowId[]
}): CrmShowcaseState {
  const connected = input.hasToken || input.serverToken
  const open = input.availableFlows.filter((flow) => input.enabledFlows.includes(flow))
  const total = input.availableFlows.length
  const flows =
    open.length === 0
      ? `Aucun flux ouvert sur ${total}.`
      : `${open.length} flux ouvert${open.length > 1 ? 's' : ''} sur ${total} : ${open
          .map((flow) => crmFlowDefinitions[flow].label.toLowerCase())
          .join(', ')}.`
  return connected
    ? { connected, label: 'Branché', detail: flows }
    : { connected, label: 'Pas encore branché', detail: `Aucun jeton d’accès réglé. ${flows}` }
}
