import { LienRetour } from '../../../../components/ui/lien-retour.tsx'
import { requirePermission } from '../../../../lib/auth/staff.ts'
import { formatDateTime } from '../../../../lib/dates.ts'
import { currentTimeZone } from '../../../../lib/tenant.ts'
import { formatBytes } from '../../../../modules/clients/pieces-regles.ts'
import { ContractModelForm } from '../../../../modules/contrats/domiciliation-equipe.tsx'
import { currentContractModel } from '../../../../modules/contrats/domiciliation-queries.ts'

export const metadata = { title: 'Contrat de domiciliation' }

/**
 * Réglages > Domiciliation > Contrat de domiciliation (ADR 091) : le modèle
 * que l'accueil remet au client après son devis accepté, et qu'il signe en
 * ligne. Un nouveau dépôt remplace le modèle pour les remises suivantes ; les
 * contrats déjà remis gardent leur version, figée.
 */
export default async function ContractModelPage() {
  await requirePermission('centre.configurer')
  const [model, timeZone] = await Promise.all([currentContractModel(), currentTimeZone()])

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <LienRetour href="/reglages" label="Réglages" />
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Contrat de domiciliation</h1>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">
          Le modèle que l’accueil remet au client une fois son devis accepté, depuis Domiciliation &gt; Pièces et
          contrats. Le client le lit et le signe dans son espace (signature électronique simple : case « Je signe »,
          nom, date et heure, adresse IP) ; le PDF signé est conservé tel quel, chiffré, dans le stockage européen.
        </p>
      </div>

      <section aria-labelledby="modele-titre" className="flex flex-col gap-3 rounded-lg border border-border bg-white p-4">
        <h2 id="modele-titre" className="text-sm font-semibold tracking-tight">
          Modèle en service
        </h2>
        {model ? (
          <p className="text-sm">
            <a
              href={`/reglages/contrat-domiciliation/modele/${model.id}`}
              target="_blank"
              rel="noopener"
              className="font-medium text-primary underline-offset-2 hover:underline"
            >
              {model.fileName}
              <span className="sr-only"> (nouvel onglet)</span>
            </a>{' '}
            <span className="text-muted-foreground tabular">
              · {formatBytes(model.byteSize)} · déposé le {formatDateTime(model.createdAt, timeZone)}
              {model.uploadedByName ? ` par ${model.uploadedByName}` : ''}
            </span>
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Aucun modèle pour l’instant. Déposez-le ci-dessous ; en attendant, l’accueil peut joindre le contrat de
            chaque client au moment de le remettre.
          </p>
        )}
        <ContractModelForm replacing={Boolean(model)} />
      </section>
    </div>
  )
}
