import { isMaintenanceRequest, maintenanceNotFound } from '../../../../lib/maintenance.ts'
import { pushConsumptionInvoices } from '../../../../modules/crm/factures-brouillon-envoi.ts'

/**
 * Factures brouillon des consommations dans Dolibarr (ADR 101) : met le
 * registre à jour, puis crée une facture brouillon par client et par mois (le
 * jour d'envoi réglé, ADR 093) et une par pli pour le courrier au pli. Sans
 * effet tant que la direction n'a pas coché « Le site crée les factures
 * brouillon dans le CRM » (Réglages > Connexion au CRM).
 *
 * Appelée chaque jour par une tâche du serveur (infra/serveur/README.md) avec
 * le jeton `MAINTENANCE_TOKEN`. Rejouable : une facture déjà créée est
 * retrouvée par sa référence client, jamais recréée. Rend le compte des
 * factures ; le détail de chacune est au journal des échanges du centre.
 *
 * Le lot de facturation du site (`/api/maintenance/facturation`) reste arrêté.
 */
export async function POST(request: Request) {
  if (!isMaintenanceRequest(request)) return maintenanceNotFound()
  return Response.json(await pushConsumptionInvoices())
}
