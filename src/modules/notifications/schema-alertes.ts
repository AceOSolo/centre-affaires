import { sql } from 'drizzle-orm'
import { char, index, mysqlEnum, mysqlTable, uniqueIndex } from 'drizzle-orm/mysql-core'

import { instant, primaryKeyId } from '../../db/columns.ts'
import { staffMembers } from '../../db/staff.ts'
import { tenantId } from '../../db/tenants.ts'

/**
 * Qui, dans l'équipe, reçoit le courriel « demande à valider » (recette du
 * 27/11, ADR 090) : un type de demande par produit de `produits.ts`, plus
 * « Autres demandes » — les rayons du menu et de la page « Demandes ».
 *
 * La liste est recopiée ici plutôt que tirée de `produits.ts` : c'est une
 * énumération en base, qu'une migration seule fait évoluer.
 * `alertes.test.ts` vérifie qu'elle suit les produits.
 */
export const requestAlertTypes = ['salles', 'bureaux', 'domiciliation', 'vehicules', 'materiel', 'autres'] as const
export type RequestAlertType = (typeof requestAlertTypes)[number]

/**
 * Une ligne par membre et par type de demande. Sans aucune ligne pour un
 * type, le réglage par défaut s'applique : tous les exploitants
 * (`alertes.ts`). Un membre retiré de l'équipe ne reçoit plus rien, ligne ou
 * pas : la lecture ne garde que les membres actifs.
 */
export const requestAlertRecipients = mysqlTable(
  'request_alert_recipients',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    requestType: mysqlEnum('request_type', requestAlertTypes).notNull(),
    staffMemberId: char('staff_member_id', { length: 36 })
      .notNull()
      .references(() => staffMembers.id, { onDelete: 'restrict' }),
    createdAt: instant('created_at').notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    uniqueIndex('request_alert_recipients_member_key').on(table.tenantId, table.requestType, table.staffMemberId),
    index('request_alert_recipients_member_idx').on(table.staffMemberId),
  ],
)

export type RequestAlertRecipient = typeof requestAlertRecipients.$inferSelect
