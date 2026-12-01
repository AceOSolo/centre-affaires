import type { CrmConnectorId } from './connecteurs.ts'
import { crmFlowDefinitions, type CrmFlowId } from './flux.ts'

/**
 * La vitrine des CRM de « Connexion au CRM » (ADR 098) : une carte par CRM
 * courant. Depuis l'ADR 102, tous ont un connecteur (`catalogue.ts`) : la
 * carte du CRM du centre dit l'état de sa connexion, les autres se choisissent
 * d'un clic, avec un lien vers la page officielle où l'on crée sa clé d'accès.
 * Une carte sans connecteur (`connector` absent) reste possible : elle dit
 * « Bientôt disponible ».
 *
 * Module pur. Les logos officiels sont des fichiers du dépôt (`public/crm/`,
 * SVG ou PNG carré) : aucun site tiers n'est appelé à l'affichage.
 */

export type CrmShowcaseEntry = {
  /** Identifiant de la carte. */
  id: string
  /** Fichier du logo officiel, carré, sous `public/crm/`. */
  logo: string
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
    logo: 'dolibarr.png',
    label: 'Dolibarr',
    summary: 'ERP et CRM libre : tiers, devis, contrats et facturation du centre.',
    connector: 'dolibarr',
  },
  {
    id: 'axonaut',
    connector: 'axonaut',
    logo: 'axonaut.png',
    label: 'Axonaut',
    summary: 'Logiciel de gestion français pour TPE : CRM, devis, factures et trésorerie.',
    keyPageUrl: 'https://axonaut.com/api/v2/doc',
  },
  {
    id: 'hubspot',
    connector: 'hubspot',
    logo: 'hubspot.svg',
    label: 'HubSpot',
    summary: 'CRM marketing et commercial : contacts, entreprises, transactions.',
    keyPageUrl: 'https://developers.hubspot.com/docs/api/private-apps',
  },
  {
    id: 'odoo',
    connector: 'odoo',
    logo: 'odoo.svg',
    label: 'Odoo',
    summary: 'Suite de gestion libre : CRM, ventes, facturation, comptabilité.',
    keyPageUrl: 'https://www.odoo.com/documentation/18.0/developer/reference/external_api.html',
  },
  {
    id: 'pipedrive',
    connector: 'pipedrive',
    logo: 'pipedrive.png',
    label: 'Pipedrive',
    summary: 'CRM de suivi des ventes, organisé en pipeline d’affaires.',
    keyPageUrl: 'https://pipedrive.readme.io/docs/how-to-find-the-api-token',
  },
  {
    id: 'salesforce',
    connector: 'salesforce',
    logo: 'salesforce.svg',
    label: 'Salesforce',
    summary: 'Le CRM des grandes équipes commerciales, très paramétrable.',
    keyPageUrl: 'https://help.salesforce.com/s/articleView?id=sf.connected_app_create.htm',
  },
  {
    id: 'sellsy',
    connector: 'sellsy',
    logo: 'sellsy.png',
    label: 'Sellsy',
    summary: 'CRM et facturation français pour PME : prospects, devis, factures.',
    keyPageUrl: 'https://api.sellsy.com/doc/v2/',
  },
  {
    id: 'zoho-crm',
    connector: 'zoho',
    logo: 'zoho-crm.svg',
    label: 'Zoho CRM',
    summary: 'CRM en ligne de la suite Zoho, hébergeable en Europe.',
    keyPageUrl: 'https://api-console.zoho.eu/',
  },
]

/**
 * Ordre d'affichage : Dolibarr d'abord (le CRM du centre, le premier branché),
 * puis les CRM branchables, puis les autres, chaque groupe par ordre
 * alphabétique — choix par défaut, à confirmer en recette.
 */
export function orderShowcase(list: readonly CrmShowcaseEntry[]): CrmShowcaseEntry[] {
  const rank = (entry: CrmShowcaseEntry) => (entry.connector === 'dolibarr' ? 0 : entry.connector ? 1 : 2)
  return [...list].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label, 'fr', { sensitivity: 'base' }))
}

export const crmShowcase: readonly CrmShowcaseEntry[] = orderShowcase(entries)

export const crmLogoPath = (entry: CrmShowcaseEntry) => `/crm/${entry.logo}`

/** Ce que la carte d'un CRM branchable dit de sa connexion. */
export type CrmShowcaseState = { connected: boolean; label: string; detail: string }

/**
 * Branché = le CRM peut appeler le site : un jeton est réglé dans l'écran, ou
 * l'ancien jeton du serveur est encore posé (`acces.ts`). Pour un CRM en ligne
 * (ADR 102), que le site appelle : ses identifiants sont enregistrés
 * (`credentialsSet`). Le détail dit les flux ouverts parmi ceux que le
 * connecteur sait servir.
 */
export function crmShowcaseState(input: {
  hasToken: boolean
  serverToken: boolean
  /** CRM en ligne : ses identifiants sont enregistrés. Absent pour Dolibarr. */
  credentialsSet?: boolean
  enabledFlows: readonly CrmFlowId[]
  availableFlows: readonly CrmFlowId[]
}): CrmShowcaseState {
  const api = input.credentialsSet !== undefined
  const connected = api ? Boolean(input.credentialsSet) : input.hasToken || input.serverToken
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
    : { connected, label: 'Pas encore branché', detail: `${api ? 'Identifiants non réglés.' : 'Aucun jeton d’accès réglé.'} ${flows}` }
}
