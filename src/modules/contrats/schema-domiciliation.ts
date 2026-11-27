import { sql } from 'drizzle-orm'
import {
  char,
  check,
  foreignKey,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  smallint,
  tinyint,
  unique,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core'

import { instant, primaryKeyId, timestamps } from '../../db/columns.ts'
import { staffMembers } from '../../db/staff.ts'
import { tenantId } from '../../db/tenants.ts'
import { clientMembers, clients } from '../clients/schema.ts'
import { proposals } from '../facturation/schema-devis.ts'

/**
 * Contrat de domiciliation remis et signé en ligne (recette du 27/11, lot 5,
 * ADR 091). Signature électronique simple dans le site : le client lit le
 * PDF remis, coche « Je signe », écrit son nom ; la base horodate, le site
 * garde l'adresse IP et le navigateur ; le PDF est figé, chiffré dans le
 * stockage européen, et ne se remplace pas. L'accueil valide ensuite : c'est
 * ce qui ouvre l'espace de domiciliation (courrier).
 *
 * Règles de la base : `src/db/regles/36-contrat-domiciliation.sql` (`CA033`).
 */

/**
 * Modèle de contrat déposé par le centre (Réglages > Domiciliation). Chaque
 * dépôt est une ligne de plus, jamais modifiée : le plus récent sert aux
 * remises suivantes, les contrats déjà remis gardent leur propre copie.
 */
export const domiciliationContractModels = mysqlTable(
  'domiciliation_contract_models',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    /** Nom du fichier déposé, pour le reconnaître à l'écran. */
    fileName: varchar('file_name', { length: 200 }).notNull(),
    storageKey: varchar('storage_key', { length: 255 }).notNull(),
    encryptionKeyVersion: smallint('encryption_key_version').notNull(),
    byteSize: int('byte_size').notNull(),
    /** Empreinte SHA-256 du PDF en clair, en hexadécimal minuscule. */
    sha256: char('sha256', { length: 64 }).notNull(),
    uploadedBy: char('uploaded_by', { length: 36 })
      .notNull()
      .references(() => staffMembers.id, { onDelete: 'restrict' }),
    createdAt: instant('created_at').notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    unique('domiciliation_contract_models_tenant_id_id_key').on(table.tenantId, table.id),
    unique('domiciliation_contract_models_storage_key_key').on(table.storageKey),
    check('domiciliation_contract_models_byte_size_valid', sql`${table.byteSize} between 1 and 10485760`),
    check('domiciliation_contract_models_sha256_format', sql`REGEXP_LIKE(${table.sha256}, '^[0-9a-f]{64}$', 'c')`),
    check('domiciliation_contract_models_file_name_valid', sql`trim(${table.fileName}) <> ''`),
    index('domiciliation_contract_models_tenant_idx').on(table.tenantId, table.createdAt),
  ],
)

export type DomiciliationContractModel = typeof domiciliationContractModels.$inferSelect

/**
 * Où en est un contrat remis :
 *
 * - `remitted` : remis par l'accueil, à lire et signer par le client ;
 * - `signed` : signé par le client, à valider par l'accueil ;
 * - `validated` : validé, l'espace de domiciliation est ouvert ;
 * - `withdrawn` : retiré par l'accueil (erreur, contrat à refaire), conservé.
 */
export const domiciliationAgreementStatuses = ['remitted', 'signed', 'validated', 'withdrawn'] as const
export type DomiciliationAgreementStatus = (typeof domiciliationAgreementStatuses)[number]

export const domiciliationAgreements = mysqlTable(
  'domiciliation_agreements',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    clientId: char('client_id', { length: 36 }).notNull(),
    /** Devis de domiciliation accepté qui précède la remise. */
    proposalId: char('proposal_id', { length: 36 }),
    /** Modèle du centre dont le PDF est la copie ; nul pour un PDF propre au client. */
    modelId: char('model_id', { length: 36 }),
    status: mysqlEnum('status', domiciliationAgreementStatuses).notNull().default('remitted'),
    /** Le PDF remis, figé : sa copie chiffrée, sa taille, son empreinte. */
    fileName: varchar('file_name', { length: 200 }).notNull(),
    storageKey: varchar('storage_key', { length: 255 }).notNull(),
    encryptionKeyVersion: smallint('encryption_key_version').notNull(),
    byteSize: int('byte_size').notNull(),
    sha256: char('sha256', { length: 64 }).notNull(),
    remittedAt: instant('remitted_at').notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    remittedBy: char('remitted_by', { length: 36 })
      .notNull()
      .references(() => staffMembers.id, { onDelete: 'restrict' }),
    /** Posée par la base au passage à `signed`. */
    signedAt: instant('signed_at'),
    signedByMemberId: char('signed_by_member_id', { length: 36 }),
    /** Nom écrit par le signataire sous « Je signe ». */
    signerName: varchar('signer_name', { length: 120 }),
    /** Adresse IP du signataire, lue derrière le relais (`ipDuVisiteur`). */
    signerIp: varchar('signer_ip', { length: 64 }),
    signerUserAgent: varchar('signer_user_agent', { length: 300 }),
    /** Posée par la base au passage à `validated`. */
    validatedAt: instant('validated_at'),
    validatedBy: char('validated_by', { length: 36 }).references(() => staffMembers.id, { onDelete: 'restrict' }),
    /** Posée par la base au passage à `withdrawn`. */
    withdrawnAt: instant('withdrawn_at'),
    withdrawnBy: char('withdrawn_by', { length: 36 }).references(() => staffMembers.id, { onDelete: 'restrict' }),
    withdrawalReason: varchar('withdrawal_reason', { length: 500 }),
    ...timestamps(),
    /**
     * 1 tant que le contrat attend une signature ou une validation, `NULL`
     * ensuite : un seul contrat ouvert par entreprise (index unique, qui
     * ignore les `NULL`).
     */
    openLive: tinyint('open_live').generatedAlwaysAs(sql`if(status in ('remitted', 'signed'), 1, null)`, {
      mode: 'virtual',
    }),
  },
  (table) => [
    unique('domiciliation_agreements_tenant_id_id_key').on(table.tenantId, table.id),
    unique('domiciliation_agreements_storage_key_key').on(table.storageKey),
    uniqueIndex('domiciliation_agreements_open_key').on(table.tenantId, table.clientId, table.openLive),
    foreignKey({
      name: 'domiciliation_agreements_client_fk',
      columns: [table.tenantId, table.clientId],
      foreignColumns: [clients.tenantId, clients.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'domiciliation_agreements_proposal_fk',
      columns: [table.tenantId, table.proposalId],
      foreignColumns: [proposals.tenantId, proposals.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'domiciliation_agreements_model_fk',
      columns: [table.tenantId, table.modelId],
      foreignColumns: [domiciliationContractModels.tenantId, domiciliationContractModels.id],
    }).onDelete('restrict'),
    // Le signataire relève de l'entreprise du contrat.
    foreignKey({
      name: 'domiciliation_agreements_signer_fk',
      columns: [table.tenantId, table.clientId, table.signedByMemberId],
      foreignColumns: [clientMembers.tenantId, clientMembers.clientId, clientMembers.id],
    }).onDelete('restrict'),
    check('domiciliation_agreements_byte_size_valid', sql`${table.byteSize} between 1 and 10485760`),
    check('domiciliation_agreements_sha256_format', sql`REGEXP_LIKE(${table.sha256}, '^[0-9a-f]{64}$', 'c')`),
    check('domiciliation_agreements_file_name_valid', sql`trim(${table.fileName}) <> ''`),
    // Une signature a sa date, sa personne et son nom ; un contrat non signé n'en a pas.
    // Écrit en OU de cas : pas de `case` dans un CHECK MySQL, et un CHECK qui vaut NULL passe.
    check(
      'domiciliation_agreements_signature_traced',
      sql`(${table.signedAt} is null and ${table.signedByMemberId} is null and ${table.signerName} is null and ${table.signerIp} is null and ${table.signerUserAgent} is null)
        or (${table.signedAt} is not null and ${table.signedByMemberId} is not null and ${table.signerName} is not null and trim(${table.signerName}) <> '')`,
    ),
    check(
      'domiciliation_agreements_status_consistent',
      sql`(${table.status} = 'remitted' and ${table.signedAt} is null and ${table.validatedAt} is null and ${table.validatedBy} is null and ${table.withdrawnAt} is null and ${table.withdrawnBy} is null)
        or (${table.status} = 'signed' and ${table.signedAt} is not null and ${table.validatedAt} is null and ${table.validatedBy} is null and ${table.withdrawnAt} is null and ${table.withdrawnBy} is null)
        or (${table.status} = 'validated' and ${table.signedAt} is not null and ${table.validatedAt} is not null and ${table.validatedBy} is not null and ${table.withdrawnAt} is null and ${table.withdrawnBy} is null)
        or (${table.status} = 'withdrawn' and ${table.validatedAt} is null and ${table.withdrawnAt} is not null and ${table.withdrawnBy} is not null)`,
    ),
    index('domiciliation_agreements_client_idx').on(table.tenantId, table.clientId, table.remittedAt),
    index('domiciliation_agreements_status_idx').on(table.tenantId, table.status),
  ],
)

export type DomiciliationAgreement = typeof domiciliationAgreements.$inferSelect
