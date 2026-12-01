import type { CrmConnector } from '../connecteurs.ts'
import { crmFlows, type CrmFlowId } from '../flux.ts'
import { axonautConnector } from './axonaut.ts'
import type { CrmApiConnector, CrmApiId } from './commun.ts'
import { hubspotConnector } from './hubspot.ts'
import { odooConnector } from './odoo.ts'
import { pipedriveConnector } from './pipedrive.ts'
import { salesforceConnector } from './salesforce.ts'
import { sellsyConnector } from './sellsy.ts'
import { zohoConnector } from './zoho.ts'

/**
 * Les CRM en ligne (ADR 102). Le `Record` fait vérifier par le compilateur
 * qu'aucun n'est oublié.
 */
export const crmApiConnectors: Record<CrmApiId, CrmApiConnector> = {
  axonaut: axonautConnector,
  hubspot: hubspotConnector,
  odoo: odooConnector,
  pipedrive: pipedriveConnector,
  salesforce: salesforceConnector,
  sellsy: sellsyConnector,
  zoho: zohoConnector,
}

/**
 * Les flux qu'un CRM en ligne sait servir, tirés de ce que son connecteur
 * sait faire : « Devis » s'il crée des devis, « Consommations » s'il crée des
 * factures brouillon, les flux reçus s'il sait les lire.
 */
export function apiFlows(api: CrmApiConnector): CrmFlowId[] {
  return crmFlows.filter((flow) => {
    if (flow === 'quotes') return Boolean(api.quotes)
    if (flow === 'consumptions') return Boolean(api.invoices)
    return Boolean(api.pull[flow])
  })
}

/** Ce que l'écran dit de chaque flux d'un CRM en ligne, à la place des routes de Dolibarr. */
function flowLines(api: CrmApiConnector): Partial<Record<CrmFlowId, readonly string[]>> {
  const lines: Partial<Record<CrmFlowId, readonly string[]>> = {}
  for (const flow of apiFlows(api)) {
    lines[flow] = [
      flow === 'quotes'
        ? `Le site crée les devis dans ${api.label} et en relit l’issue`
        : flow === 'consumptions'
          ? `Le site crée les factures brouillon dans ${api.label}`
          : `Le site relit ${api.label} tous les quarts d’heure`,
    ]
  }
  return lines
}

/** L'entrée du catalogue commun (`catalogue.ts`) d'un CRM en ligne. */
export function apiCatalogEntry(api: CrmApiConnector): CrmConnector {
  return {
    id: api.id,
    label: api.label,
    flows: apiFlows(api),
    routes: flowLines(api),
    notice: 'docs/integrations/crm-en-ligne.md',
    outbound: {
      keyLabel: `Identifiants ${api.label}`,
      keyHelp: api.setupSteps.join(' '),
      urlHelp: '',
      urlExample: '',
    },
    // Les CRM en ligne s'éprouvent par `api.test` (`test-connexion.ts`).
    testConnection: async () => ({ ok: false, statusCode: null, message: `${api.label} s’éprouve par ses identifiants.` }),
    api,
  }
}
