import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  char,
  check,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core'

import { deletedAt, primaryKeyId, timestamps } from './columns.ts'
import { tenantContext } from './contexte.ts'

/*
 * Énumérations des paramètres du centre (ADR 023, 026, 027). Déclarées ici et
 * non dans `facturation` : `tenants` les porte, et `facturation` importe déjà
 * ce fichier — l'inverse ferait une boucle d'imports.
 */

/**
 * Règle de prorata d'une période partielle (ADR 023, amende l'ADR 006).
 *
 * - `calendar_days` : jours couverts sur jours réels de la période civile,
 *   bornes comprises (règle de l'ADR 006, par défaut) ;
 * - `thirty_day_month` : mois commercial de 30 jours (base 30) ;
 * - `none` : pas de prorata, une période entamée est due en entier.
 */
export const prorataRules = ['calendar_days', 'thirty_day_month', 'none'] as const
export type ProrataRule = (typeof prorataRules)[number]
export const prorataRuleEnum = (name: string) => mysqlEnum(name, prorataRules)

/**
 * Moment où le récurrent (loyers, forfaits) est facturé (ADR 026) : à échoir,
 * la période qui commence, ou échu, la période écoulée. Les réservations et
 * les actes sont toujours facturés échus.
 */
export const recurringBillingTimings = ['in_advance', 'in_arrears'] as const
export type RecurringBillingTiming = (typeof recurringBillingTimings)[number]
export const recurringBillingTimingEnum = (name: string) => mysqlEnum(name, recurringBillingTimings)

/**
 * Mode de paiement (ADR 016, ADR 027) : suivi à la main, sans prestataire.
 * `direct_debit` est le prélèvement SEPA, sur mandat (`sepa_mandates`).
 */
export const paymentMethods = ['transfer', 'direct_debit', 'other'] as const
export type PaymentMethod = (typeof paymentMethods)[number]
export const paymentMethodEnum = (name: string) => mysqlEnum(name, paymentMethods)

/** Mention de pénalités de retard par défaut (art. L. 441-10 du Code de commerce). */
export const DEFAULT_LATE_PAYMENT_PENALTY_TEXT =
  'Pénalités de retard : taux d’intérêt appliqué par la Banque centrale européenne à son opération de refinancement la plus récente, majoré de 10 points de pourcentage (art. L. 441-10 du Code de commerce).'

export const DEFAULT_EARLY_PAYMENT_DISCOUNT_TEXT = 'Pas d’escompte pour paiement anticipé.'

/**
 * Logo des courriels (ADR 080), tel que `tenants.email_logo` le garde : le
 * fichier est dans le stockage objet, ses dimensions servent aux attributs
 * `width` et `height` que certaines messageries exigent.
 */
export type EmailLogo = {
  id: string
  /** Clé dans le stockage objet. */
  key: string
  contentType: 'image/png' | 'image/jpeg' | 'image/svg+xml'
  byteSize: number
  width: number
  height: number
}

/**
 * Centre unique tant que le produit est mono-centre. Cet identifiant est aussi
 * écrit en dur dans la migration 0002 (création de la ligne) et dans la
 * fonction `tenant_id_default()` : les trois doivent rester synchronisés.
 */
export const DEFAULT_TENANT_ID = '01999f00-0000-7000-8000-000000000001'

export const tenants = mysqlTable('tenants', {
  id: primaryKeyId(),
  name: text('name').notNull(),
  slug: varchar('slug', { length: 100 }).notNull().unique(),
  /** Fuseau d'affichage du centre (IANA), la base reste en UTC. */
  timezone: varchar('timezone', { length: 64 }).notNull().default('Europe/Paris'),
  /** ISO 4217, accompagne les montants stockés en centimes. */
  currency: char('currency', { length: 3 }).notNull().default('EUR'),
  bookingLeadHours: int('booking_lead_hours').notNull().default(0),
  bookingHorizonDays: int('booking_horizon_days').notNull().default(90),
  /**
   * Durée maximale d'une demande en ligne, en jours d'affilée, par clé de
   * produit (`ressources/produits.ts`) : `{ "vehicules": 7 }` (ADR 061). Une
   * clé absente prend la valeur par défaut du produit
   * (`reservations/durees.ts`) ; un objet plutôt qu'une colonne par produit,
   * pour qu'un produit nouveau n'appelle pas de migration.
   */
  bookingMaxDays: json('booking_max_days')
    .$type<Partial<Record<string, number>>>()
    .notNull()
    .default(sql`(JSON_OBJECT())`),
  /**
   * Formules de location des bureaux (ADR 076) : une demande en ligne à la
   * semaine couvre au plus tant de semaines, une demande au mois tant de mois.
   * Au-delà, le client passe par l'accueil.
   */
  bookingMaxWeeks: int('booking_max_weeks').notNull().default(4),
  bookingMaxMonths: int('booking_max_months').notNull().default(12),
  /**
   * Modification et annulation par le client depuis son espace (ADR 076) :
   * possibles jusqu'à tant de jours avant le début de la réservation, à l'heure
   * du centre (0 : jusqu'au début). Vérifié aussi par la base
   * (`booking_client_change_deadline`, `24-formules-et-modifications.sql`).
   */
  bookingChangeDays: int('booking_change_days').notNull().default(7),
  /**
   * Configurations des salles proposées au client (ADR 087) : réunion,
   * théâtre, en U, debout… `[{ key, label }]`, la clé stable, le libellé
   * renommable. Null : la liste par défaut (`ressources/capacites.ts`). Les
   * capacités de chaque salle par configuration sont dans ses `attributes`.
   */
  roomLayouts: json('room_layouts').$type<{ key: string; label: string }[] | null>(),

  /*
   * Identité publique du centre.
   *
   * En base et non en dur dans la page : c'est ce qui change d'un centre à
   * l'autre, et la décision 1 veut que le passage au multi-centres ne demande
   * pas de reprise. Un second centre aura son nom, son adresse et son logo sans
   * qu'on touche au code.
   */
  /** Signature affichée sous le nom — « Cultivateur de relations ». */
  tagline: text('tagline'),
  /** Personne morale qui exploite le centre, pour les mentions légales. */
  legalName: text('legal_name'),
  addressLine1: text('address_line1'),
  /** Complément : bâtiment, pavillon, étage. */
  addressLine2: text('address_line2'),
  postalCode: text('postal_code'),
  city: text('city'),
  /** ISO 3166-1 alpha-2, comme sur `clients`. */
  country: char('country', { length: 2 }).notNull().default('FR'),
  phone: text('phone'),
  email: text('email'),
  websiteUrl: text('website_url'),
  /**
   * Chemin du logo servi par l'application, jamais une URL externe : une image
   * appelée chez un tiers lui livrerait l'adresse IP de chaque visiteur, ce que
   * l'ADR 004 refuse déjà pour les polices.
   */
  logoPath: text('logo_path'),
  /**
   * Variante du logo pour fond sombre. La charte interdit de recolorer le logo :
   * il faut donc le fichier prévu pour ça, pas un filtre CSS.
   */
  logoLightPath: text('logo_light_path'),
  /** Photo d'en-tête du site public, servie depuis notre domaine elle aussi. */
  heroImagePath: text('hero_image_path'),
  /**
   * Réseaux du centre : `[{ label, url }]`.
   *
   * En JSONB plutôt qu'une colonne par réseau — ils vont et viennent, et leur
   * liste n'est jamais interrogée, seulement affichée.
   */
  socialLinks: json('social_links')
    .$type<{ label: string; url: string }[]>()
    .notNull()
    .default(sql`(JSON_ARRAY())`),
  /**
   * Logo déposé pour l'en-tête des courriels (ADR 080), rangé dans le
   * stockage européen et servi par `/medias/centre/logo/…`. Nul : les
   * courriels prennent le logo du site (`logo_path`).
   */
  emailLogo: json('email_logo').$type<EmailLogo | null>(),
  /**
   * Lignes de la signature des courriels, sous le nom du centre (ADR 080).
   * Nulle : adresse, téléphone, adresse électronique et site du centre, lus
   * dans les colonnes ci-dessus.
   */
  emailSignature: varchar('email_signature', { length: 600 }),

  /*
   * Durées de conservation du courrier (RGPD, ADR 015), en mois. Par centre :
   * elles s'écrivent dans le contrat de domiciliation, et deux centres n'ont
   * pas forcément le même. Douze mois par défaut, à confirmer par le centre.
   */
  /** Numérisations, comptées depuis leur dépôt. Le fichier est effacé, la ligne reste. */
  mailScanRetentionMonths: int('mail_scan_retention_months').notNull().default(12),
  /** Journal des consultations. */
  mailAccessLogRetentionMonths: int('mail_access_log_retention_months').notNull().default(12),
  /**
   * Pages comprises dans l'ouverture d'un pli (ADR 044) : au-delà, chaque page
   * numérisée se facture au service `courrier.page`. Zéro : toutes les pages
   * se facturent, en plus de l'ouverture.
   */
  mailOpeningIncludedPages: int('mail_opening_included_pages').notNull().default(0),
  /**
   * Expéditeurs proposés à la saisie du courrier, dans l'ordre voulu par le
   * centre (ADR 079) : ajoutés, renommés, retirés, ordonnés depuis Réglages.
   * Nulle tant que le centre n'y a pas touché : la liste de départ du code
   * (`STARTING_SENDERS`) et les expéditeurs les plus saisis au centre sont
   * proposés, comme avant (ADR 058).
   */
  mailSuggestedSenders: json('mail_suggested_senders').$type<string[]>(),
  /**
   * Coordonnées des demandeurs de la page publique (ADR 005, ADR 020), en mois
   * comptés depuis la fin du créneau demandé — ou son annulation, si elle est
   * antérieure. Au terme, `anonymize_expired_public_requests()` les efface ; la
   * réservation reste.
   */
  publicRequestRetentionMonths: int('public_request_retention_months').notNull().default(12),

  /*
   * Anonymisation (R29, ADR 040), en mois. Propositions du registre
   * (`docs/rgpd/durees-de-conservation.md`), à valider par le centre. Au
   * terme, les fonctions `anonymize_*` effacent les champs personnels ; les
   * lignes restent (décision 6), les factures émises et leurs instantanés ne
   * sont jamais touchés (10 ans, art. L.123-22 du Code de commerce).
   */
  /** Prospect sans contact, compté depuis sa dernière activité (`client_last_activity_on`). */
  prospectRetentionMonths: int('prospect_retention_months').notNull().default(36),
  /** Client, compté depuis la fin de la relation (`client_last_activity_on`). */
  clientRetentionMonths: int('client_retention_months').notNull().default(60),
  /** Trace d'un membre retiré (équipe ou espace client), comptée depuis son retrait. */
  removedMemberRetentionMonths: int('removed_member_retention_months').notNull().default(12),
  /** Journal des envois de notifications (ADR 038), compté depuis l'envoi. */
  notificationLogRetentionMonths: int('notification_log_retention_months').notNull().default(12),
  /**
   * Photos d'états des lieux (ADR 039), comptées depuis la clôture de l'état
   * des lieux de sortie. Le fichier part, la ligne reste.
   */
  inspectionPhotoRetentionMonths: int('inspection_photo_retention_months').notNull().default(36),
  /** Journal des consultations des photos d'états des lieux. */
  inspectionAccessLogRetentionMonths: int('inspection_access_log_retention_months')
    .notNull()
    .default(12),
  /*
   * Pièces justificatives de la domiciliation (ADR 075), en mois. Le fichier
   * part, la ligne reste.
   */
  /** Pièces reçues ou validées, comptées depuis la fin de la relation (`client_last_activity_on`). */
  clientDocumentRetentionMonths: int('client_document_retention_months').notNull().default(60),
  /** Pièces refusées, comptées depuis le refus : elles ne servent plus. */
  refusedClientDocumentRetentionMonths: int('refused_client_document_retention_months').notNull().default(3),
  /** Journal des consultations des pièces. */
  clientDocumentAccessLogRetentionMonths: int('client_document_access_log_retention_months')
    .notNull()
    .default(12),

  /*
   * Identité légale du vendeur, figée dans chaque facture émise (mentions
   * obligatoires, ADR 026). `legal_name` et l'adresse sont plus haut.
   */
  /** Forme juridique : « SAS », « SARL ». */
  legalForm: text('legal_form'),
  /** Capital social, en centimes. `bigint` : 21,5 M€ dépassent un `integer`. */
  shareCapitalCents: bigint('share_capital_cents', { mode: 'number' }),
  /** Neuf chiffres, sans espace. */
  siren: text('siren'),
  /** Quatorze chiffres, sans espace ; commence par le SIREN. */
  siret: text('siret'),
  /** Numéro de TVA intracommunautaire, sans espace : `FR12345678901`. */
  vatNumber: text('vat_number'),
  /** Ville du greffe d'immatriculation : « RCS Vienne ». */
  rcsCity: text('rcs_city'),

  /*
   * Règlement (ADR 027). L'IBAN du centre est imprimé sur chaque facture payée
   * par virement : c'est une coordonnée publique du vendeur, stockée en clair.
   * Celui d'un client (mandat SEPA) est chiffré, jamais en clair.
   */
  /** IBAN du compte du centre, en majuscules sans espace. */
  bankIban: text('bank_iban'),
  bankBic: text('bank_bic'),
  /** Identifiant créancier SEPA (ICS) : `FR12ZZZ123456`. */
  sepaCreditorId: text('sepa_creditor_id'),
  /** Mode de paiement attendu d'un client sans mandat de prélèvement actif. */
  defaultPaymentMethod: paymentMethodEnum('default_payment_method').notNull().default('transfer'),

  /*
   * Règles tarifaires du centre (R10, ADR 023, amende les ADR 006 et 009) :
   * en base pour se régler par centre (D5). Valeurs par défaut = conventions
   * des ADR 006 et 009, à valider par le centre.
   */
  prorataRule: prorataRuleEnum('prorata_rule').notNull().default('calendar_days'),
  /**
   * Tolérance avant qu'une unité entamée ne soit due, en minutes. 0 : toute
   * unité entamée est due (ADR 006) ; 10 : une réunion de 1 h 10 compte 1 h.
   */
  startedUnitToleranceMinutes: int('started_unit_tolerance_minutes').notNull().default(0),
  /** Durée d'une demi-journée vendue, en minutes (240 : ADR 009). */
  halfDayMinutes: int('half_day_minutes').notNull().default(240),
  /**
   * Seuils qui imposent l'unité d'une réservation d'un jour (ADR 085, lus
   * « au-delà de » depuis l'ADR 088) : au-delà de tant de minutes, une
   * demi-journée, puis une journée. Les deux ou aucun ; aucun : l'unité la
   * moins chère.
   */
  halfDayFromMinutes: int('half_day_from_minutes'),
  dayFromMinutes: int('day_from_minutes'),
  /**
   * Phrase qui explique chaque unité de temps au client (ADR 088), par unité.
   * Une unité absente prend la phrase tirée des règles (`unites.ts`).
   */
  rateUnitPhrases: json('rate_unit_phrases').$type<Partial<Record<'hour' | 'half_day' | 'day' | 'week' | 'month', string>>>(),
  /** Taux de TVA par défaut, en points de base : 2000 = 20 %. */
  defaultVatRateBp: int('default_vat_rate_bp').notNull().default(2000),

  /* Facturation (ADR 026). */
  /** Échéance par défaut d'une facture, en jours après son émission. */
  invoicePaymentTermsDays: int('invoice_payment_terms_days').notNull().default(30),
  recurringBillingTiming: recurringBillingTimingEnum('recurring_billing_timing')
    .notNull()
    .default('in_advance'),
  /**
   * Option pour le paiement de la TVA d'après les débits (prestations de
   * services) : la mention figure alors sur les factures. Faux : TVA exigible
   * à l'encaissement, régime par défaut des services.
   */
  vatOnDebits: boolean('vat_on_debits').notNull().default(false),
  latePaymentPenaltyText: varchar('late_payment_penalty_text', { length: 1000 })
    .notNull()
    .default(DEFAULT_LATE_PAYMENT_PENALTY_TEXT),
  /** Indemnité forfaitaire pour frais de recouvrement, en centimes (40 € : art. D. 441-5). */
  recoveryIndemnityCents: int('recovery_indemnity_cents').notNull().default(4000),
  earlyPaymentDiscountText: varchar('early_payment_discount_text', { length: 500 })
    .notNull()
    .default(DEFAULT_EARLY_PAYMENT_DISCOUNT_TEXT),
  /** Mentions complémentaires imprimées au pied des factures. */
  invoiceFooterText: text('invoice_footer_text'),

  /* Export comptable (ADR 027) : codes des journaux. Les comptes sont dans `accounting_accounts`. */
  accountingSalesJournal: varchar('accounting_sales_journal', { length: 8 }).notNull().default('VE'),
  accountingBankJournal: varchar('accounting_bank_journal', { length: 8 }).notNull().default('BQ'),

  ...timestamps(),
  deletedAt: deletedAt(),
}, (table) => [
  check('tenants_booking_delays_valid', sql`${table.bookingLeadHours} >= 0 and ${table.bookingHorizonDays} between 1 and 365 and ${table.bookingLeadHours} < ${table.bookingHorizonDays} * 24`),
  check(
    'tenants_booking_formulas_valid',
    sql`${table.bookingMaxWeeks} between 1 and 52 and ${table.bookingMaxMonths} between 1 and 24 and ${table.bookingChangeDays} between 0 and 90`,
  ),
  check(
    'tenants_mail_retention_valid',
    sql`${table.mailScanRetentionMonths} between 1 and 120 and ${table.mailAccessLogRetentionMonths} between 1 and 120`,
  ),
  check(
    'tenants_mail_included_pages_valid',
    sql`${table.mailOpeningIncludedPages} between 0 and 1000`,
  ),
  // Une liste de 200 expéditeurs au plus (ADR 079) ; nulle : celle du code.
  check(
    'tenants_mail_suggested_senders_valid',
    sql`${table.mailSuggestedSenders} is null or (json_type(${table.mailSuggestedSenders}) = 'ARRAY' and json_length(${table.mailSuggestedSenders}) <= 200)`,
  ),
  check(
    'tenants_public_request_retention_valid',
    sql`${table.publicRequestRetentionMonths} between 1 and 120`,
  ),
  check(
    'tenants_anonymization_retention_valid',
    sql`${table.prospectRetentionMonths} between 1 and 120 and ${table.clientRetentionMonths} between 1 and 120 and ${table.removedMemberRetentionMonths} between 1 and 120`,
  ),
  check(
    'tenants_notification_retention_valid',
    sql`${table.notificationLogRetentionMonths} between 1 and 120`,
  ),
  check(
    'tenants_inspection_retention_valid',
    sql`${table.inspectionPhotoRetentionMonths} between 1 and 120 and ${table.inspectionAccessLogRetentionMonths} between 1 and 120`,
  ),
  check(
    'tenants_client_document_retention_valid',
    sql`${table.clientDocumentRetentionMonths} between 1 and 120 and ${table.refusedClientDocumentRetentionMonths} between 1 and 120 and ${table.clientDocumentAccessLogRetentionMonths} between 1 and 120`,
  ),
  check('tenants_siren_format', sql`${table.siren} is null or REGEXP_LIKE(${table.siren}, '^[0-9]{9}$', 'c')`),
  check(
    'tenants_siret_format',
    sql`${table.siret} is null or (REGEXP_LIKE(${table.siret}, '^[0-9]{14}$', 'c') and (${table.siren} is null or left(${table.siret}, 9) = ${table.siren}))`,
  ),
  check(
    'tenants_vat_number_format',
    sql`${table.vatNumber} is null or REGEXP_LIKE(${table.vatNumber}, '^[A-Z]{2}[0-9A-Z]{2,13}$', 'c')`,
  ),
  check(
    'tenants_share_capital_positive',
    sql`${table.shareCapitalCents} is null or ${table.shareCapitalCents} >= 0`,
  ),
  check(
    'tenants_bank_iban_format',
    sql`${table.bankIban} is null or REGEXP_LIKE(${table.bankIban}, '^[A-Z]{2}[0-9]{2}[0-9A-Z]{11,30}$', 'c')`,
  ),
  check(
    'tenants_bank_bic_format',
    sql`${table.bankBic} is null or REGEXP_LIKE(${table.bankBic}, '^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$', 'c')`,
  ),
  check(
    'tenants_sepa_creditor_id_format',
    sql`${table.sepaCreditorId} is null or REGEXP_LIKE(${table.sepaCreditorId}, '^[A-Z]{2}[0-9]{2}[0-9A-Z]{1,31}$', 'c')`,
  ),
  check(
    'tenants_pricing_rules_valid',
    sql`${table.startedUnitToleranceMinutes} between 0 and 59 and ${table.halfDayMinutes} between 60 and 720 and ${table.defaultVatRateBp} between 0 and 10000`,
  ),
    check(
      'tenants_unit_thresholds_valid',
      sql`(${table.halfDayFromMinutes} is null and ${table.dayFromMinutes} is null) or (${table.halfDayFromMinutes} is not null and ${table.dayFromMinutes} is not null and ${table.halfDayFromMinutes} >= 1 and ${table.halfDayFromMinutes} < ${table.dayFromMinutes} and ${table.dayFromMinutes} <= 1440)`,
    ),
  // 60 jours au plus après l'émission : plafond légal (art. L. 441-10).
  check(
    'tenants_invoicing_rules_valid',
    sql`${table.invoicePaymentTermsDays} between 0 and 60 and ${table.recoveryIndemnityCents} >= 0 and trim(${table.latePaymentPenaltyText}) <> '' and trim(${table.earlyPaymentDiscountText}) <> ''`,
  ),
  check(
    'tenants_accounting_journals_valid',
    sql`REGEXP_LIKE(${table.accountingSalesJournal}, '^[0-9A-Z]{1,8}$', 'c') and REGEXP_LIKE(${table.accountingBankJournal}, '^[0-9A-Z]{1,8}$', 'c')`,
  ),
  // Courriels (ADR 080) : une signature vide s'écrit nulle (signature
  // automatique), le logo est un objet.
  check(
    'tenants_email_signature_valid',
    sql`${table.emailSignature} is null or trim(${table.emailSignature}) <> ''`,
  ),
  check(
    'tenants_email_logo_valid',
    sql`${table.emailLogo} is null or json_type(${table.emailLogo}) = 'OBJECT'`,
  ),
])

/**
 * Colonne `tenant_id` de toutes les tables métier.
 *
 * Valeur par défaut : le centre du contexte de `withTenant()` (calculé côté
 * application, `tenantContext`), ou le centre unique. MySQL n'a pas de Row
 * Level Security : l'isolation se fait dans le code (voir `withTenant()` dans
 * `src/db/index.ts` et ADR 042). La valeur par défaut posée en base sert aux
 * insertions en SQL direct.
 */
export const tenantId = () =>
  char('tenant_id', { length: 36 })
    .notNull()
    .default(DEFAULT_TENANT_ID)
    .$defaultFn(() => tenantContext.getStore() ?? DEFAULT_TENANT_ID)
    .references(() => tenants.id, { onDelete: 'restrict' })

export type Tenant = typeof tenants.$inferSelect
export type NewTenant = typeof tenants.$inferInsert
