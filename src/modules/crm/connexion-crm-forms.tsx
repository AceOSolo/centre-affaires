'use client'

import { useActionState, useState } from 'react'

import { ErrorSummary } from '../../components/ui/error-summary.tsx'
import { BanIcon, CheckIcon } from '../../components/ui/icons.tsx'
import {
  clearCrmKeyAction,
  crmTokenAction,
  saveCrmFlowsAction,
  saveCrmInvoicePushAction,
  saveCrmQuotePushAction,
  saveCrmSettingsAction,
  testCrmConnectionAction,
  type CrmFormState,
  type CrmTestState,
  type CrmTokenState,
} from './actions.ts'

/*
 * Formulaires de l'écran « Connexion au CRM » (ADR 065). Toute soumission rend
 * un état : libellé d'attente sur le bouton, puis succès ou échec annoncé
 * (`aria-live`), placé près du bouton qui l'a provoqué.
 */

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const fieldClass =
  'w-full rounded-sm border border-border bg-white px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/40 aria-[invalid=true]:border-destructive'
const labelClass = 'block text-sm font-medium text-foreground'
const helpClass = 'mt-1 text-xs text-muted-foreground'
const primaryButton = `rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors duration-150 ease-out hover:bg-primary-hover disabled:opacity-50 ${focus}`
const secondaryButton = `rounded-md border border-border bg-white px-4 py-2 text-sm font-medium transition-colors duration-150 ease-out hover:bg-muted disabled:opacity-50 ${focus}`
const dangerButton = `rounded-md border border-destructive/30 bg-white px-4 py-2 text-sm font-medium text-destructive transition-colors duration-150 ease-out hover:bg-destructive/5 disabled:opacity-50 ${focus}`

/** Réponse d'un formulaire, annoncée aux lecteurs d'écran. La région existe avant d'être remplie. */
function Outcome({ ok, message }: { ok?: string; message?: string }) {
  return (
    <p aria-live="polite" className="text-sm empty:hidden">
      {ok && (
        <span className="inline-flex items-start gap-1.5 text-primary">
          <CheckIcon size={20} className="shrink-0" />
          {ok}
        </span>
      )}
      {message && (
        <span className="inline-flex items-start gap-1.5 text-destructive">
          <BanIcon size={20} className="shrink-0" />
          {message}
        </span>
      )}
    </p>
  )
}

/* ------------------------------------------------------------------------ */
/* Le CRM, son adresse, la clé pour l'appeler                               */
/* ------------------------------------------------------------------------ */

/** Un CRM en ligne (ADR 102) tel que le formulaire le montre : ses champs d'identifiants, ses étapes. */
export type CrmApiFormOption = {
  label: string
  fields: {
    name: string
    label: string
    help: string
    secret: boolean
    kind?: 'text' | 'url' | 'select'
    options?: readonly { value: string; label: string }[]
    example?: string
    optional?: boolean
    defaultValue?: string
  }[]
  /** Valeurs non secrètes enregistrées, si c'est le CRM du centre. */
  values: Record<string, string>
  /** Des identifiants sont enregistrés pour ce CRM : un champ secret laissé vide les garde. */
  saved: boolean
  steps: readonly string[]
  keyPageUrl: string
  limits: readonly string[]
}

export function CrmSettingsForm({
  connectors,
  connector,
  initialConnector,
  baseUrl,
  keyStatus,
  keyLabel,
  keyHelp,
  urlHelp,
  urlExample,
  apiForms,
}: {
  connectors: { value: string; label: string }[]
  connector: string
  /** CRM choisi dans la vitrine (`?crm=`), pas encore enregistré. */
  initialConnector?: string
  baseUrl: string
  /** « Clé enregistrée le … » ou « Aucune clé ». */
  keyStatus: string
  keyLabel: string
  keyHelp: string
  urlHelp: string
  urlExample: string
  /** Les CRM en ligne, par identifiant. */
  apiForms: Record<string, CrmApiFormOption>
}) {
  const [state, formAction, pending] = useActionState<CrmFormState, FormData>(saveCrmSettingsAction, null)
  const [selected, setSelected] = useState(state?.values?.connector ?? initialConnector ?? connector)
  const errors = state?.fieldErrors as Record<string, string> | undefined
  const describe = (field: string, help: boolean) =>
    [help ? `${field}-aide` : '', errors?.[field] ? `${field}-erreur` : ''].filter(Boolean).join(' ') || undefined
  const api = apiForms[selected]
  const labels: Record<string, string> = { connector: 'CRM', baseUrl: 'Adresse du CRM', key: keyLabel }
  for (const field of api?.fields ?? []) labels[`cred_${field.name}`] = field.label

  return (
    <div className="flex flex-col gap-3">
      {/* Remonté après chaque envoi : la clé saisie ne reste jamais dans le champ. */}
      <form key={JSON.stringify(state ?? '')} action={formAction} className="flex flex-col gap-4" noValidate>
        <ErrorSummary errors={errors} labels={labels} />
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <div>
            <label className={labelClass} htmlFor="connector">
              CRM
            </label>
            <select
              id="connector"
              name="connector"
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
              aria-invalid={errors?.connector ? true : undefined}
              aria-describedby={describe('connector', true)}
              className={`${fieldClass} mt-1`}
            >
              {connectors.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <p id="connector-aide" className={helpClass}>
              {selected !== connector
                ? 'Changer de CRM retire les identifiants et le jeton de l’ancien, à l’enregistrement.'
                : api
                  ? `Le site appelle ${api.label} : rien à installer de son côté.`
                  : 'Dolibarr appelle le site avec son connecteur.'}
            </p>
            {errors?.connector && (
              <p id="connector-erreur" role="alert" className="mt-1 text-xs text-destructive">
                {errors.connector}
              </p>
            )}
          </div>
          {!api && (
            <div>
              <label className={labelClass} htmlFor="baseUrl">
                Adresse du CRM <span className="font-normal text-muted-foreground">(facultative)</span>
              </label>
              <input
                id="baseUrl"
                name="baseUrl"
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                defaultValue={state?.values?.baseUrl ?? baseUrl}
                aria-invalid={errors?.baseUrl ? true : undefined}
                aria-describedby={describe('baseUrl', true)}
                className={`${fieldClass} mt-1`}
              />
              <p id="baseUrl-aide" className={helpClass}>
                {urlHelp} Par exemple : {urlExample}
              </p>
              {errors?.baseUrl && (
                <p id="baseUrl-erreur" role="alert" className="mt-1 text-xs text-destructive">
                  {errors.baseUrl}
                </p>
              )}
            </div>
          )}
        </div>
        {api ? (
          <ApiCredentialFields
            api={api}
            current={selected === connector}
            errors={errors}
            values={state?.values?.credentials}
            describe={describe}
          />
        ) : (
          <div className="max-w-xl">
            <label className={labelClass} htmlFor="key">
              {keyLabel} <span className="font-normal text-muted-foreground">(facultative)</span>
            </label>
            <input
              id="key"
              name="key"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              aria-invalid={errors?.key ? true : undefined}
              aria-describedby={describe('key', true)}
              className={`${fieldClass} mt-1`}
            />
            <p id="key-aide" className={helpClass}>
              {keyStatus} {keyHelp} Laisser vide pour garder la clé enregistrée.
            </p>
            {errors?.key && (
              <p id="key-erreur" role="alert" className="mt-1 text-xs text-destructive">
                {errors.key}
              </p>
            )}
          </div>
        )}
        <div>
          <button type="submit" disabled={pending} className={primaryButton}>
            {pending ? 'Enregistrement…' : 'Enregistrer'}
          </button>
        </div>
      </form>
      <Outcome ok={state?.ok} message={state?.message} />
    </div>
  )
}

/** Les identifiants d'un CRM en ligne : ses étapes, ses champs, ce qu'il ne permet pas. */
function ApiCredentialFields({
  api,
  current,
  errors,
  values,
  describe,
}: {
  api: CrmApiFormOption
  /** C'est le CRM enregistré : ses valeurs et ses secrets sont là. */
  current: boolean
  errors: Record<string, string> | undefined
  values: Record<string, string> | undefined
  describe: (field: string, help: boolean) => string | undefined
}) {
  const saved = current && api.saved
  return (
    <div className="flex flex-col gap-4">
      {api.steps.length > 0 && (
        <div className="max-w-[75ch] rounded-md bg-muted px-4 py-3 text-sm">
          <p className="font-medium">Créer l’accès dans {api.label}</p>
          <ol className="mt-1 list-decimal space-y-1 pl-5 text-muted-foreground">
            {api.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <a
            href={api.keyPageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`mt-2 inline-flex items-center gap-1 rounded-sm text-primary underline-offset-2 hover:underline ${focus}`}
          >
            Documentation officielle de {api.label}
            <span className="sr-only"> (nouvel onglet)</span>
          </a>
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {api.fields.map((field) => {
          const name = `cred_${field.name}`
          const error = errors?.[name]
          const value = values?.[field.name] ?? (current ? api.values[field.name] : undefined) ?? ''
          const optional = field.optional || Boolean(field.defaultValue) || (field.secret && saved)
          const common = {
            id: name,
            name,
            'aria-invalid': error ? true : undefined,
            'aria-describedby': describe(name, true),
            className: `${fieldClass} mt-1`,
          }
          return (
            <div key={field.name}>
              <label className={labelClass} htmlFor={name}>
                {field.label}
                {optional && <span className="font-normal text-muted-foreground"> (facultatif)</span>}
              </label>
              {field.kind === 'select' && field.options ? (
                <select {...common} defaultValue={value || field.defaultValue}>
                  {field.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  {...common}
                  type={field.secret ? 'password' : field.kind === 'url' ? 'url' : 'text'}
                  inputMode={field.kind === 'url' ? 'url' : undefined}
                  autoComplete={field.secret ? 'new-password' : 'off'}
                  spellCheck={false}
                  defaultValue={field.secret ? undefined : value}
                />
              )}
              <p id={`${name}-aide`} className={helpClass}>
                {field.help}
                {field.example ? ` Par exemple : ${field.example}` : ''}
                {field.secret && saved ? ' Enregistré, chiffré, jamais réaffiché : laisser vide pour le garder.' : ''}
              </p>
              {error && (
                <p id={`${name}-erreur`} role="alert" className="mt-1 text-xs text-destructive">
                  {error}
                </p>
              )}
            </div>
          )
        })}
      </div>
      {api.limits.length > 0 && (
        <div className="max-w-[75ch] text-sm">
          <p className="font-medium">Ce que {api.label} ne permet pas</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
            {api.limits.map((limit) => (
              <li key={limit}>{limit}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export function ClearCrmKeyForm() {
  const [state, formAction, pending] = useActionState<CrmFormState, FormData>(clearCrmKeyAction, null)
  return (
    <div className="flex flex-col gap-2">
      <form action={formAction}>
        <button type="submit" disabled={pending} className={dangerButton}>
          {pending ? 'Effacement…' : 'Effacer la clé'}
        </button>
      </form>
      <Outcome ok={state?.ok} />
    </div>
  )
}

/* ------------------------------------------------------------------------ */
/* Le jeton que le CRM présente au site                                     */
/* ------------------------------------------------------------------------ */

export function CrmTokenPanel({
  hasToken,
  serverToken,
  appUrl,
  productsRoute,
}: {
  hasToken: boolean
  /** Nom de la variable du serveur encore en vigueur (`DOLIBARR_API_TOKEN`), si elle l'est. */
  serverToken?: string
  /** Adresse publique du site (`APP_URL`), pour composer l'adresse du webhook. */
  appUrl: string
  /** Route du webhook des produits, s'il en a une (Dolibarr). */
  productsRoute?: string
}) {
  // Le jeton tout juste généré vit dans l'état de l'action, tant que la page
  // reste ouverte ; un retrait le remplace par son propre message.
  const [state, formAction, pending] = useActionState<CrmTokenState, FormData>(crmTokenAction, null)
  const token = state?.token

  return (
    <div className="flex flex-col gap-3">
      {token && <OneTimeToken token={token} appUrl={appUrl} productsRoute={productsRoute} />}

      <div className="flex flex-wrap items-start gap-2">
        {hasToken || serverToken ? (
          // Confirmation sans script : remplacer le jeton en vigueur coupe le
          // CRM jusqu'à ce que son développeur pose le nouveau.
          <details className="sm:max-w-sm">
            <summary className={`${hasToken ? secondaryButton : primaryButton} cursor-pointer list-none text-center`}>
              {hasToken ? 'Renouveler le jeton…' : 'Générer un jeton…'}
            </summary>
            <div className="mt-2 flex flex-col gap-2 rounded-md border border-border p-3">
              <p className="text-xs text-muted-foreground">
                {hasToken ? 'L’ancien jeton' : `Le jeton du serveur (${serverToken})`} cesse aussitôt de
                fonctionner : le CRM n’appelle plus le site tant que son développeur n’a pas posé le nouveau.
              </p>
              <form action={formAction}>
                <input type="hidden" name="intent" value="generer" />
                <button type="submit" disabled={pending} className={`${primaryButton} w-full`}>
                  {pending ? 'Génération…' : hasToken ? 'Confirmer le renouvellement' : 'Confirmer et générer'}
                </button>
              </form>
            </div>
          </details>
        ) : (
          <form action={formAction}>
            <input type="hidden" name="intent" value="generer" />
            <button type="submit" disabled={pending} className={primaryButton}>
              {pending ? 'Génération…' : 'Générer un jeton'}
            </button>
          </form>
        )}
        {hasToken && (
          <details className="sm:max-w-sm">
            <summary className={`${dangerButton} cursor-pointer list-none text-center`}>Retirer le jeton…</summary>
            <div className="mt-2 flex flex-col gap-2 rounded-md border border-border p-3">
              <p className="text-xs text-muted-foreground">
                Le CRM ne peut plus appeler le site avec ce jeton. Si le serveur a encore son ancien jeton,
                celui-ci vaut de nouveau.
              </p>
              <form action={formAction}>
                <input type="hidden" name="intent" value="retirer" />
                <button type="submit" disabled={pending} className={`${dangerButton} w-full`}>
                  {pending ? 'Retrait…' : 'Confirmer le retrait'}
                </button>
              </form>
            </div>
          </details>
        )}
      </div>
      <Outcome ok={state?.ok} />
    </div>
  )
}

/** Le jeton, montré une fois, avec ce qu'il faut pour le remettre au développeur du CRM. */
function OneTimeToken({ token, appUrl, productsRoute }: { token: string; appUrl: string; productsRoute?: string }) {
  const [copied, setCopied] = useState<string | undefined>()
  const webhook = productsRoute && appUrl ? `${appUrl.replace(/\/+$/, '')}${productsRoute}?jeton=${token}` : undefined

  const copy = async (what: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(what)
    } catch {
      setCopied(undefined)
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-accent bg-accent/5 px-4 py-3">
      <p className="text-sm font-medium">Copiez ce jeton maintenant : il ne sera plus jamais affiché.</p>
      <div>
        <label className={labelClass} htmlFor="jeton-genere">
          Jeton du CRM
        </label>
        <div className="mt-1 flex flex-col gap-2 sm:flex-row">
          <input
            id="jeton-genere"
            readOnly
            value={token}
            onFocus={(event) => event.currentTarget.select()}
            className={`${fieldClass} break-all`}
          />
          <button type="button" onClick={() => copy('jeton', token)} className={`${secondaryButton} shrink-0`}>
            Copier le jeton
          </button>
        </div>
        <p className={helpClass}>
          À présenter dans l’en-tête <span className="font-medium text-foreground">Authorization: Bearer</span> suivi du
          jeton.
        </p>
      </div>
      {webhook && (
        <div>
          <label className={labelClass} htmlFor="webhook-genere">
            Adresse du webhook des produits
          </label>
          <div className="mt-1 flex flex-col gap-2 sm:flex-row">
            <input
              id="webhook-genere"
              readOnly
              value={webhook}
              onFocus={(event) => event.currentTarget.select()}
              className={`${fieldClass} break-all`}
            />
            <button type="button" onClick={() => copy('webhook', webhook)} className={`${secondaryButton} shrink-0`}>
              Copier l’adresse
            </button>
          </div>
          <p className={helpClass}>À déclarer comme cible du module Webhook de Dolibarr, à la place de l’ancienne.</p>
        </div>
      )}
      <p aria-live="polite" className="text-sm text-primary empty:hidden">
        {copied === 'jeton' ? 'Jeton copié.' : copied === 'webhook' ? 'Adresse copiée.' : ''}
      </p>
    </div>
  )
}

/* ------------------------------------------------------------------------ */
/* Flux échangés                                                            */
/* ------------------------------------------------------------------------ */

export type CrmFlowOption = {
  id: string
  label: string
  description: string
  direction: string
  routes: readonly string[]
  /** Servi par le site pour ce CRM ; sinon « à venir », non cochable. */
  available: boolean
  enabled: boolean
}

export function CrmFlowsForm({
  flows,
  consumptionsFrom,
}: {
  flows: CrmFlowOption[]
  /** Premier jour des consommations transmises (ADR 066) ; nul tant que le flux n'a pas été ouvert. */
  consumptionsFrom: string | null
}) {
  const [state, formAction, pending] = useActionState<CrmFormState, FormData>(saveCrmFlowsAction, null)
  const fromError = state?.fieldErrors?.consumptionsFrom
  return (
    <div className="flex flex-col gap-3">
      <form action={formAction} className="flex flex-col gap-3" noValidate>
        <ErrorSummary
          errors={state?.fieldErrors as Record<string, string> | undefined}
          labels={{ flows: 'Flux', consumptionsFrom: 'Date de départ des consommations' }}
        />
        <fieldset
          id="flows"
          className="flex flex-col gap-2"
          aria-describedby={state?.fieldErrors?.flows ? 'flux-erreur' : undefined}
        >
          <legend className="sr-only">Flux activés</legend>
          {flows.map((flow) => (
            <div
              key={flow.id}
              className={`flex gap-3 rounded-lg border border-border px-4 py-3 ${flow.available ? 'bg-white' : 'bg-muted'}`}
            >
              {/* Le label agrandit la cible au-delà des 24 px demandés. */}
              <label htmlFor={`flux-${flow.id}`} className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center">
                <input
                  id={`flux-${flow.id}`}
                  type="checkbox"
                  name="flows"
                  value={flow.id}
                  defaultChecked={flow.available && flow.enabled}
                  disabled={!flow.available}
                  aria-describedby={`flux-${flow.id}-aide`}
                  className={`size-4 accent-primary ${focus}`}
                />
              </label>
              <div className="min-w-0">
                <label htmlFor={`flux-${flow.id}`} className="text-sm font-medium">
                  {flow.label}
                </label>
                <span className="ml-2 text-xs text-muted-foreground">{flow.direction}</span>
                {!flow.available && (
                  <span className="ml-2 rounded-sm border border-border bg-white px-1.5 py-0.5 text-xs text-muted-foreground">
                    À venir
                  </span>
                )}
                <p id={`flux-${flow.id}-aide`} className="mt-0.5 text-sm text-muted-foreground">
                  {flow.description}
                  {flow.available && flow.routes.length > 0 && (
                    <span className="mt-0.5 block text-xs break-words">{flow.routes.join(' · ')}</span>
                  )}
                </p>
                {flow.id === 'consumptions' && flow.available && (
                  <div className="mt-2 max-w-xs">
                    <label className={labelClass} htmlFor="consumptionsFrom">
                      Transmettre les consommations faites à partir du
                    </label>
                    <input
                      id="consumptionsFrom"
                      name="consumptionsFrom"
                      type="date"
                      defaultValue={consumptionsFrom ?? ''}
                      aria-invalid={fromError ? true : undefined}
                      aria-describedby={['consumptionsFrom-aide', fromError ? 'consumptionsFrom-erreur' : ''].filter(Boolean).join(' ')}
                      className={`${fieldClass} mt-1 tabular`}
                    />
                    <p id="consumptionsFrom-aide" className={helpClass}>
                      Rien d’antérieur ne part : ce que le centre a déjà facturé à la main ne l’est pas deux fois.
                      Vide : à partir d’aujourd’hui.
                    </p>
                    {fromError && (
                      <p id="consumptionsFrom-erreur" role="alert" className="mt-1 text-xs text-destructive">
                        {fromError}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
        </fieldset>
        {state?.fieldErrors?.flows && (
          <p id="flux-erreur" role="alert" className="text-sm text-destructive">
            {state.fieldErrors.flows}
          </p>
        )}
        <div>
          <button type="submit" disabled={pending} className={primaryButton}>
            {pending ? 'Enregistrement…' : 'Enregistrer les flux'}
          </button>
        </div>
      </form>
      <Outcome ok={state?.ok} />
    </div>
  )
}

/* ------------------------------------------------------------------------ */
/* Envoi des devis au CRM (ADR 073)                                         */
/* ------------------------------------------------------------------------ */

type ExtrafieldTexts = { proposal: string; contact: string; thirdparty: string }

/** Les trois objets créés dans le CRM, chacun avec ses champs complémentaires obligatoires. */
const extrafieldBlocks = [
  {
    key: 'proposal',
    name: 'quoteExtrafields',
    label: 'Champs complémentaires des devis',
    help: 'Les champs « options_… » de vos devis Dolibarr que le site ne peut pas deviner, avec leur valeur. Ils s’ajoutent à ceux que le site remplit seul (dates de la demande, lieu, période souhaitée, nombre de participants, détail de la demande) et l’emportent sur eux.',
  },
  {
    key: 'thirdparty',
    name: 'thirdpartyExtrafields',
    label: 'Champs complémentaires des tiers',
    help: 'Les champs obligatoires de vos tiers Dolibarr, pour un tiers que le site crée.',
  },
  {
    key: 'contact',
    name: 'contactExtrafields',
    label: 'Champs complémentaires des contacts',
    help: 'Les champs obligatoires de vos contacts Dolibarr, pour un contact que le site crée.',
  },
] as const

export function CrmQuotePushForm({
  enabled,
  validate,
  extrafields,
  defaults,
  ready,
  onlineCrm,
}: {
  enabled: boolean
  /** Valider la proposition dans le CRM après sa création. */
  validate: boolean
  /** Champs complémentaires réglés pour chaque objet, en JSON mis en forme (vide : rien de réglé). */
  extrafields: ExtrafieldTexts
  /** Ce que le site envoie pour un objet dont le champ est vide. */
  defaults: ExtrafieldTexts
  /** L'adresse et la clé du CRM sont réglées : sans elles, l'envoi ne peut pas être voulu. */
  ready: boolean
  /**
   * CRM en ligne (ADR 102) : ni validation à la création ni champs
   * complémentaires, qui sont propres à Dolibarr — ils sont gardés tels quels
   * (champs cachés) pour un retour à Dolibarr.
   */
  onlineCrm?: { label: string; supported: boolean }
}) {
  const [state, formAction, pending] = useActionState<CrmFormState, FormData>(saveCrmQuotePushAction, null)
  if (onlineCrm && !onlineCrm.supported) {
    return <p className="text-sm text-muted-foreground">{onlineCrm.label} n’a pas de devis que le site puisse créer par son API.</p>
  }
  const errors = state?.fieldErrors
  return (
    <div className="flex flex-col gap-3">
      <form action={formAction} className="flex flex-col gap-4" noValidate>
        <ErrorSummary
          errors={errors as Record<string, string> | undefined}
          labels={{
            pushQuotes: 'Envoi des devis',
            quoteExtrafields: 'Champs complémentaires des devis',
            thirdpartyExtrafields: 'Champs complémentaires des tiers',
            contactExtrafields: 'Champs complémentaires des contacts',
          }}
        />
        <div className="flex gap-3">
          <label htmlFor="pushQuotes" className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center">
            <input
              id="pushQuotes"
              type="checkbox"
              name="pushQuotes"
              defaultChecked={enabled}
              aria-describedby={['pushQuotes-aide', errors?.pushQuotes ? 'pushQuotes-erreur' : ''].filter(Boolean).join(' ')}
              className={`size-4 accent-primary ${focus}`}
            />
          </label>
          <div className="min-w-0">
            <label htmlFor="pushQuotes" className="text-sm font-medium">
              Le site crée les devis dans le CRM
            </label>
            <p id="pushQuotes-aide" className={helpClass}>
              {onlineCrm
                ? `Dès qu’un devis est prêt (demande chiffrée, ou devis validé par l’accueil), le site retrouve ou crée l’entreprise et son contact dans ${onlineCrm.label}, puis y crée le devis ; l’issue (accepté, refusé) suit dans les deux sens. Désactivé : aucun devis ne part vers ${onlineCrm.label}.`
                : 'Dès qu’un devis est prêt (demande chiffrée, ou devis validé par l’accueil), le site retrouve ou crée le tiers et son contact dans le CRM, puis y crée la proposition. Le CRM n’a plus à venir chercher ces devis. Désactivé : le CRM les récupère comme avant.'}
              {!ready && (onlineCrm ? ' Enregistrez d’abord les identifiants, plus haut sur cette page.' : ' Réglez d’abord l’adresse et la clé du CRM, plus haut sur cette page.')}
            </p>
            {errors?.pushQuotes && (
              <p id="pushQuotes-erreur" role="alert" className="mt-1 text-xs text-destructive">
                {errors.pushQuotes}
              </p>
            )}
          </div>
        </div>
        {onlineCrm ? (
          <>
            {validate && <input type="hidden" name="validateQuotes" value="on" />}
            {extrafieldBlocks.map((block) => (
              <input key={block.name} type="hidden" name={block.name} value={extrafields[block.key]} />
            ))}
          </>
        ) : (
        <>
        <div className="flex gap-3">
          <label htmlFor="validateQuotes" className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center">
            <input
              id="validateQuotes"
              type="checkbox"
              name="validateQuotes"
              defaultChecked={validate}
              aria-describedby="validateQuotes-aide"
              className={`size-4 accent-primary ${focus}`}
            />
          </label>
          <div className="min-w-0">
            <label htmlFor="validateQuotes" className="text-sm font-medium">
              Valider le devis dans le CRM après sa création
            </label>
            <p id="validateQuotes-aide" className={helpClass}>
              La proposition prend son numéro définitif, sans relecture : elle ne reste pas en brouillon. Désactivé :
              l’accueil la valide dans le CRM.
            </p>
          </div>
        </div>
        {extrafieldBlocks.map((block) => {
          const error = errors?.[block.name]
          return (
            <div key={block.name} className="max-w-xl">
              <label className={labelClass} htmlFor={block.name}>
                {block.label} <span className="font-normal text-muted-foreground">(JSON, facultatif)</span>
              </label>
              <textarea
                id={block.name}
                name={block.name}
                rows={5}
                spellCheck={false}
                defaultValue={state?.values?.[block.name] ?? extrafields[block.key]}
                aria-invalid={error ? true : undefined}
                aria-describedby={[`${block.name}-aide`, error ? `${block.name}-erreur` : ''].filter(Boolean).join(' ')}
                className={`${fieldClass} mt-1`}
              />
              <p id={`${block.name}-aide`} className={helpClass}>
                {block.help} Laissé vide, le site envoie : <span className="whitespace-pre-wrap break-words">{defaults[block.key].replace(/\s+/g, ' ')}</span>
              </p>
              {error && (
                <p id={`${block.name}-erreur`} role="alert" className="mt-1 text-xs text-destructive">
                  {error}
                </p>
              )}
            </div>
          )
        })}
        </>
        )}
        <div>
          <button type="submit" disabled={pending} className={primaryButton}>
            {pending ? 'Enregistrement…' : 'Enregistrer l’envoi des devis'}
          </button>
        </div>
      </form>
      <Outcome ok={state?.ok} />
    </div>
  )
}

/* ------------------------------------------------------------------------ */
/* Factures brouillon des consommations (ADR 101)                           */
/* ------------------------------------------------------------------------ */

export function CrmInvoicePushForm({
  enabled,
  ready,
  monthlyDay,
  unsupported,
}: {
  enabled: boolean
  /** Adresse et clé du CRM réglées, flux « Consommations facturables » ouvert. */
  ready: boolean
  /** Jour d'envoi du mois (Réglages > Facturation du courrier, ADR 093). */
  monthlyDay: number
  /** Le CRM en ligne ne sait pas créer de facture brouillon (ADR 102) : la phrase qui le dit. */
  unsupported?: string
}) {
  const [state, formAction, pending] = useActionState<CrmFormState, FormData>(saveCrmInvoicePushAction, null)
  if (unsupported) return <p className="text-sm text-muted-foreground">{unsupported}</p>
  const errors = state?.fieldErrors
  return (
    <div className="flex flex-col gap-3">
      <form action={formAction} className="flex flex-col gap-4" noValidate>
        <ErrorSummary errors={errors as Record<string, string> | undefined} labels={{ pushInvoices: 'Factures brouillon' }} />
        <div className="flex gap-3">
          <label htmlFor="pushInvoices" className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center">
            <input
              id="pushInvoices"
              type="checkbox"
              name="pushInvoices"
              defaultChecked={enabled}
              aria-describedby={['pushInvoices-aide', errors?.pushInvoices ? 'pushInvoices-erreur' : ''].filter(Boolean).join(' ')}
              className={`size-4 accent-primary ${focus}`}
            />
          </label>
          <div className="min-w-0">
            <label htmlFor="pushInvoices" className="text-sm font-medium">
              Le site crée les factures brouillon dans le CRM
            </label>
            <p id="pushInvoices-aide" className={helpClass}>
              Le {monthlyDay === 1 ? '1er' : monthlyDay} de chaque mois, une facture brouillon par client pour le
              mois écoulé, une ligne par consommation (courrier, réservations sans devis) ; pour le courrier
              facturé au pli, une facture par pli. Le site ne valide jamais ces factures et n’envoie rien au
              client : l’équipe les relit et les valide dans le CRM. Désactivé : le CRM vient chercher les
              consommations, comme avant.
              {!ready &&
                ' Réglez d’abord l’adresse et la clé du CRM, et ouvrez le flux « Consommations facturables », plus haut sur cette page.'}
            </p>
            {errors?.pushInvoices && (
              <p id="pushInvoices-erreur" role="alert" className="mt-1 text-xs text-destructive">
                {errors.pushInvoices}
              </p>
            )}
          </div>
        </div>
        <div>
          <button type="submit" disabled={pending} className={primaryButton}>
            {pending ? 'Enregistrement…' : 'Enregistrer les factures brouillon'}
          </button>
        </div>
      </form>
      <Outcome ok={state?.ok} />
    </div>
  )
}

/* ------------------------------------------------------------------------ */
/* Tester la connexion                                                      */
/* ------------------------------------------------------------------------ */

export function CrmTestForm() {
  const [state, formAction, pending] = useActionState<CrmTestState, FormData>(testCrmConnectionAction, null)
  return (
    <div className="flex flex-col gap-3">
      <form action={formAction}>
        <button type="submit" disabled={pending} className={secondaryButton}>
          {pending ? 'Test en cours…' : 'Tester la connexion'}
        </button>
      </form>
      <div aria-live="polite">
        {state?.lines && (
          <ul className="flex flex-col gap-1.5 text-sm">
            {state.lines.map((line, index) => (
              <li
                key={`${state.at}-${index}`}
                className={`flex items-start gap-1.5 ${line.ok === false ? 'text-destructive' : 'text-foreground'}`}
              >
                {line.ok === true && <CheckIcon size={20} className="shrink-0 text-primary" />}
                {line.ok === false && <BanIcon size={20} className="shrink-0" />}
                {line.ok === null && <span aria-hidden="true" className="inline-block size-5 shrink-0" />}
                <span>
                  <span className="sr-only">{line.ok === true ? 'Réussi : ' : line.ok === false ? 'Échec : ' : 'Information : '}</span>
                  {line.text}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
