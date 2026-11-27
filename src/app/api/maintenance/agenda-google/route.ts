import { isMaintenanceRequest, maintenanceNotFound } from '../../../../lib/maintenance.ts'
import { readGoogleCalendars } from '../../../../modules/reservations/agenda-google-queries.ts'

/**
 * Lecture planifiée des agendas Google des ressources (ADR 094) : les créneaux
 * pris directement dans Google deviennent indisponibles sur le site, même
 * quand personne n'ouvre le planning.
 *
 * Appelée toutes les 15 minutes par une tâche du serveur
 * (infra/serveur/README.md), avec le jeton `MAINTENANCE_TOKEN`. Sans jeton
 * configuré, la route n'existe pas. Le bilan (échecs compris) est inscrit sur
 * la connexion et montré dans l'espace des agendas ; la réponse ne dit rien
 * de plus.
 */
export async function POST(request: Request) {
  if (!isMaintenanceRequest(request)) return maintenanceNotFound()
  await readGoogleCalendars({ force: true })
  return Response.json({ ok: true })
}
