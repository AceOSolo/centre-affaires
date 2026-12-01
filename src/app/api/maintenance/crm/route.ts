import { isMaintenanceRequest, maintenanceNotFound } from '../../../../lib/maintenance.ts'
import { runCrmApiSync } from '../../../../modules/crm/api/synchro.ts'

/**
 * Les CRM en ligne (ADR 102) : le site crée les devis prêts et les factures
 * brouillon des consommations dans le CRM du centre (si la direction l'a
 * voulu), puis relit tiers, contrats, produits et factures émises depuis le
 * dernier passage. Sans effet pour un centre branché sur Dolibarr, qui
 * appelle lui-même le site.
 *
 * Appelée tous les quarts d'heure par une tâche du serveur
 * (infra/serveur/README.md) avec le jeton `MAINTENANCE_TOKEN`. Rejouable :
 * rien n'est créé deux fois, la lecture reprend où elle s'était arrêtée. Rend
 * les comptes ; le détail est au journal des échanges du centre.
 */
export async function POST(request: Request) {
  if (!isMaintenanceRequest(request)) return maintenanceNotFound()
  return Response.json(await runCrmApiSync())
}
