import { sql } from 'drizzle-orm'
import { char, check, foreignKey, mysqlEnum, mysqlTable, tinyint, uniqueIndex } from 'drizzle-orm/mysql-core'

import { primaryKeyId, timestamps } from '../../db/columns.ts'
import { staffMembers } from '../../db/staff.ts'
import { tenantId } from '../../db/tenants.ts'
import { clients } from '../clients/schema.ts'

/**
 * Facturation du courrier (ADR 093) : quand les actes du courrier (ouverture,
 * pages, numérisation, réexpédition et son affranchissement) partent au CRM,
 * qui en fait la facture. Le site ne facture rien (ADR 046) : il règle le
 * moment où une consommation devient « prête » (ADR 066).
 *
 * - `per_item` (« au pli ») : prête dès l'acte fait (frais relevés pour une
 *   réexpédition) ;
 * - `monthly` (« mensuel ») : les actes d'un mois sont prêts ensemble, le jour
 *   `monthly_day` du mois suivant.
 */
export const mailBillingModes = ['per_item', 'monthly'] as const
export type MailBillingMode = (typeof mailBillingModes)[number]
const mailBillingModeEnum = (name: string) => mysqlEnum(name, mailBillingModes)

/**
 * Le réglage du centre, une ligne au plus. **Sans ligne, les valeurs par
 * défaut** (`facturation-regles.ts`) : mensuel, le 1er du mois.
 */
export const mailBillingSettings = mysqlTable(
  'mail_billing_settings',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    defaultMode: mailBillingModeEnum('default_mode').notNull().default('monthly'),
    /** Jour du mois où partent les actes du mois précédent, 1 à 28. */
    monthlyDay: tinyint('monthly_day').notNull().default(1),
    updatedBy: char('updated_by', { length: 36 }).references(() => staffMembers.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('mail_billing_settings_tenant_key').on(table.tenantId),
    check('mail_billing_settings_monthly_day_valid', sql`${table.monthlyDay} between 1 and 28`),
  ],
)

/**
 * Le mode d'un client. Sans ligne, ou mode nul : celui du centre. Un réglage,
 * remplacé sur place (jamais supprimé).
 */
export const clientMailBilling = mysqlTable(
  'client_mail_billing',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    clientId: char('client_id', { length: 36 }).notNull(),
    mode: mailBillingModeEnum('mode'),
    updatedBy: char('updated_by', { length: 36 }).references(() => staffMembers.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: 'client_mail_billing_client_fk',
      columns: [table.tenantId, table.clientId],
      foreignColumns: [clients.tenantId, clients.id],
    }).onDelete('restrict'),
    uniqueIndex('client_mail_billing_client_key').on(table.tenantId, table.clientId),
  ],
)
