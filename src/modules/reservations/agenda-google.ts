import { createHash } from 'node:crypto'

import type { Resource } from '../ressources/schema.ts'
import type { GoogleEventItem } from './agenda-google-lecture.ts'
import type { Booking } from './schema.ts'

/**
 * Écriture des réservations confirmées dans un agenda Google par ressource
 * (ADR 014).
 *
 * Ce fichier ne touche ni à la base ni à Next : ses règles se testent seules.
 * Les appels à Google passent par `fetch` — six points d'entrée REST ne
 * justifient pas le SDK `googleapis` et ses dizaines de mégaoctets.
 */

/**
 * Les salles ont déjà leur agenda dans le compte du centre (ADR 072) : le site
 * écrit dedans. Les scopes les plus étroits qui le permettent :
 *
 * - `calendar.calendarlist.readonly` : la liste des agendas, pour choisir
 *   celui de chaque salle. Rien de leur contenu.
 * - `calendar.events.owned` : créer, modifier et supprimer des événements
 *   dans les agendas **dont le compte est propriétaire** — pas dans ceux qu'on
 *   lui partage. Le site n'y modifie que les événements dont il a dérivé
 *   l'identifiant (`googleEventId`) ; il lit les autres pour n'en garder que
 *   les créneaux occupés (ADR 094), sans nouvelle autorisation.
 * - `calendar.app.created` : créer un agenda pour une ressource qui n'en a pas.
 */
const CALENDAR_LIST_SCOPE = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
const EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned'
const CREATE_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created'
export const GOOGLE_SCOPES = ['openid', 'email', CALENDAR_LIST_SCOPE, EVENTS_SCOPE, CREATE_SCOPE]

/** Espace d'administration des agendas. */
export const AGENDAS_PATH = '/ressources/agendas'
/** Adresse de retour, à déclarer telle quelle dans la console Google Cloud. */
export const CALLBACK_PATH = `${AGENDAS_PATH}/retour`
/** État et vérificateur PKCE d'une connexion en cours, le temps de l'aller-retour chez Google. */
export const OAUTH_COOKIE = 'agenda_google_oauth'

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3'

/** Le client OAuth déclaré par le centre dans Google Cloud (ADR 069). */
export type GoogleClient = { clientId: string; clientSecret: string }

export type GoogleConfig = GoogleClient & {
  appUrl: string
  redirectUri: string
}

/**
 * Configuration complète, ou `undefined` s'il en manque une pièce : l'écran
 * demande alors les identifiants au lieu de proposer un bouton qui échouerait
 * chez Google.
 *
 * L'ID client et son code secret viennent de l'espace des agendas (`client`,
 * ADR 069), à défaut des variables du serveur `GOOGLE_CLIENT_*`, comme avant
 * l'écran. L'adresse du site et la clé de chiffrement restent des réglages du
 * serveur : la première sert déjà à la connexion de l'équipe, la seconde
 * protège les secrets gardés en base.
 */
export function googleConfig(
  env: Record<string, string | undefined> = process.env,
  client?: GoogleClient,
): GoogleConfig | undefined {
  const clientId = client ? client.clientId : env.GOOGLE_CLIENT_ID
  const clientSecret = client ? client.clientSecret : env.GOOGLE_CLIENT_SECRET
  const appUrl = env.APP_URL
  if (!clientId || !clientSecret || !appUrl || !env.SECRETS_ENCRYPTION_KEY) return undefined
  return { clientId, clientSecret, appUrl, redirectUri: googleRedirectUri(appUrl) }
}

/** L'URI de redirection à déclarer, à l'identique, dans le client OAuth de Google Cloud. */
export function googleRedirectUri(appUrl: string): string {
  return new URL(CALLBACK_PATH, appUrl).toString()
}

/** L'ID client tel que Google Cloud le donne : `123…-abc….apps.googleusercontent.com`. */
export function isGoogleClientId(value: string): boolean {
  return value.length <= 255 && /^[\w-]+\.apps\.googleusercontent\.com$/.test(value)
}

/** Le code secret du client : un seul mot, sans espace (`GOCSPX-…` aujourd'hui). */
export function isGoogleClientSecret(value: string): boolean {
  return /^[\x21-\x7e]{8,255}$/.test(value)
}

/** PKCE (RFC 7636) : un code intercepté au retour ne s'échange pas sans le vérificateur. */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

export function authorizationUrl(
  config: GoogleConfig,
  { state, codeChallenge }: { state: string; codeChallenge: string },
): string {
  const url = new URL(AUTH_URL)
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '),
    // Sans `offline`, pas de jeton de rafraîchissement : l'écriture cesserait
    // une heure après la connexion.
    access_type: 'offline',
    // Google ne renvoie ce jeton qu'au premier consentement ; le redemander à
    // chaque connexion évite une reconnexion qui n'en recevrait pas.
    prompt: 'consent',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  }).toString()
  return url.toString()
}

/**
 * L'écran de consentement de Google laisse décocher chaque autorisation : une
 * connexion réussie ne prouve pas que l'accès à l'agenda a été donné.
 */
export function hasCalendarScope(grantedScope: string | undefined): boolean {
  const granted = grantedScope?.split(' ') ?? []
  return [CALENDAR_LIST_SCOPE, EVENTS_SCOPE, CREATE_SCOPE].every((scope) => granted.includes(scope))
}

/**
 * Adresse du compte connecté, lue dans le jeton d'identité.
 *
 * Sans vérification de signature : le jeton vient directement du point de
 * terminaison de Google, sur TLS, dans la réponse à notre propre requête —
 * le cas que la norme OpenID Connect (§ 3.1.3.7) dispense de cette étape.
 */
export function emailFromIdToken(idToken: string | undefined): string | undefined {
  const payload = idToken?.split('.')[1]
  if (!payload) return undefined
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return typeof claims.email === 'string' && claims.email_verified !== false
      ? claims.email.toLowerCase()
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Nom de l'agenda d'une ressource dans le compte Google. Le centre y figure :
 * le compte connecté peut avoir d'autres agendas, et un jour d'autres centres.
 */
export function calendarSummaryFor(resourceName: string, tenantName: string): string {
  return `${resourceName} — ${tenantName}`
}

const EMBED_URL = 'https://calendar.google.com/calendar/embed'

/**
 * Adresse d'intégration de l'agenda d'une ressource dans une autre page (la
 * page « aide outils » de Dolibarr, ADR 064), à l'heure du centre.
 *
 * Elle ne rend pas l'agenda public : la page intégrée ne montre les
 * événements qu'à un compte Google avec qui l'agenda est partagé.
 */
export function calendarEmbedUrl(calendarId: string, timeZone: string): string {
  const url = new URL(EMBED_URL)
  url.search = new URLSearchParams({ src: calendarId, ctz: timeZone }).toString()
  return url.toString()
}

const escapeAttribute = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/**
 * Code à coller dans la page qui intègre l'agenda : celui que donne Google
 * Agenda (Paramètres de l'agenda > Intégrer l'agenda), avec un titre pour les
 * lecteurs d'écran et une largeur qui suit la page.
 */
export function calendarEmbedCode(
  { calendarId, resourceName }: { calendarId: string; resourceName: string },
  timeZone: string,
): string {
  const src = escapeAttribute(calendarEmbedUrl(calendarId, timeZone))
  const title = escapeAttribute(`Agenda Google — ${resourceName}`)
  return `<iframe src="${src}" title="${title}" style="border: 0" width="100%" height="600" frameborder="0" scrolling="no"></iframe>`
}

/**
 * Identifiant de l'événement Google, dérivé de celui de la réservation.
 *
 * Google accepte un identifiant fourni par l'appelant, en base32hex (a–v, 0–9)
 * de 5 à 1024 caractères : l'hexadécimal d'un UUID en fait partie. Dérivé, il
 * n'a pas à être stocké, et réécrire la même réservation vise toujours le même
 * événement — une validation rejouée ne crée pas de doublon.
 */
export function googleEventId(bookingId: string): string {
  return bookingId.replaceAll('-', '').toLowerCase()
}

export type CalendarAction = 'write' | 'remove' | 'none'

/**
 * Ce que l'agenda de la ressource doit refléter d'une réservation.
 *
 * Toute réservation confirmée y figure — demande acceptée ou réservation posée
 * par l'équipe : l'agenda d'une salle doit montrer son occupation réelle, pas
 * la moitié. Une demande en attente n'y est pas encore ; les indisponibilités
 * n'y sont pas du tout.
 *
 * Une réservation annulée est retirée — y compris une demande refusée, qui n'a
 * jamais eu d'événement : Google répond alors « introuvable », ce qui est déjà
 * l'état voulu.
 */
export function calendarActionFor(booking: Pick<Booking, 'kind' | 'status'>): CalendarAction {
  if (booking.kind !== 'booking') return 'none'
  if (booking.status === 'confirmed') return 'write'
  if (booking.status === 'cancelled') return 'remove'
  return 'none'
}

export type CalendarOperation = { type: 'write' | 'remove'; calendarId: string }

/**
 * Les écritures qu'une réservation demande, agenda par agenda.
 *
 * `calendars` associe une ressource à son agenda Google ; une ressource sans
 * agenda n'appelle aucune écriture. Une réservation passée d'une salle à une
 * autre (`previousResourceId`) quitte l'agenda de l'ancienne : sans cela, les
 * deux agendas la montreraient.
 */
export function calendarOperationsFor(
  booking: Pick<Booking, 'kind' | 'status' | 'resourceId'>,
  calendars: ReadonlyMap<string, string>,
  previousResourceId?: string,
): CalendarOperation[] {
  const operations: CalendarOperation[] = []
  const previous =
    booking.kind === 'booking' && previousResourceId && previousResourceId !== booking.resourceId
      ? calendars.get(previousResourceId)
      : undefined
  if (previous) operations.push({ type: 'remove', calendarId: previous })

  const action = calendarActionFor(booking)
  const current = calendars.get(booking.resourceId)
  if (current && action !== 'none') operations.push({ type: action, calendarId: current })
  return operations
}

export type CalendarEvent = {
  id: string
  status: 'confirmed'
  summary: string
  location: string
  description: string
  start: { dateTime: string; timeZone: string }
  end: { dateTime: string; timeZone: string }
}

/**
 * L'événement tel qu'il part chez Google.
 *
 * Ni le nom, ni le courriel, ni le téléphone du demandeur, ni les notes : ces
 * données personnelles restent en base, hébergée en UE (ADR 014). L'événement
 * dit quoi, où et quand, et renvoie vers la fiche du back-office pour le reste.
 *
 * Les instants partent en UTC, le fuseau du centre les accompagne pour
 * l'affichage chez Google (décision 4).
 */
export function calendarEventFor(
  booking: Pick<Booking, 'id' | 'title' | 'startsAt' | 'endsAt'>,
  resource: Pick<Resource, 'name'>,
  { timeZone, appUrl }: { timeZone: string; appUrl: string },
): CalendarEvent {
  return {
    id: googleEventId(booking.id),
    status: 'confirmed',
    summary: booking.title,
    // L'agenda est déjà celui de la ressource ; son nom sert quand plusieurs
    // agendas sont superposés dans Google.
    location: resource.name,
    description: `Fiche de la réservation : ${new URL(`/reservations/${booking.id}`, appUrl)}`,
    start: { dateTime: booking.startsAt.toISOString(), timeZone },
    end: { dateTime: booking.endsAt.toISOString(), timeZone },
  }
}

/* ------------------------------------------------------------------------ */
/* Appels à Google                                                          */
/* ------------------------------------------------------------------------ */

/** Échec d'un appel à Google, avec un message montrable à l'équipe — jamais de jeton. */
export class GoogleCalendarError extends Error {
  // Champs déclarés puis affectés : voir `BookingConflictError` dans `queries.ts`.
  readonly status: number | undefined
  /** Trop d'appels trop vite : réessayer un peu plus tard a une chance d'aboutir. */
  readonly rateLimited: boolean
  /** Seule une reconnexion du compte y remédie : accès retiré, ou autorisations manquantes. */
  readonly reconnect: boolean

  constructor(message: string, status?: number, rateLimited = false, reconnect = false) {
    super(message)
    this.name = 'GoogleCalendarError'
    this.status = status
    this.rateLimited = rateLimited
    this.reconnect = reconnect
  }
}

async function call(url: string, init: RequestInit): Promise<Response> {
  try {
    // Une validation ne doit pas laisser une requête pendue derrière elle.
    return await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) })
  } catch {
    throw new GoogleCalendarError('Google Agenda ne répond pas.')
  }
}

async function failure(response: Response, context: string): Promise<GoogleCalendarError> {
  let code = ''
  try {
    // OAuth répond `{ error: "invalid_grant" }`, l'API Agenda
    // `{ error: { errors: [{ reason: "rateLimitExceeded" }] } }`.
    const body = await response.json()
    code =
      typeof body.error === 'string'
        ? body.error
        : (body.error?.errors?.[0]?.reason ?? body.error?.status ?? '')
  } catch {
    // Corps illisible : le statut HTTP suffira.
  }
  if (code === 'invalid_grant') {
    return new GoogleCalendarError(
      "Google a retiré l'accès (révoqué depuis le compte Google, ou expiré) : reconnectez le compte.",
      response.status,
      false,
      true,
    )
  }
  // Connexion faite avant l'ADR 072, ou autorisation décochée chez Google.
  if (code === 'insufficientPermissions' || code === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') {
    return new GoogleCalendarError(
      "Le compte Google n'a pas donné l'accès à ses agendas : reconnectez-le, en laissant cochées les autorisations Google Agenda.",
      response.status,
      false,
      true,
    )
  }
  // Les points de terminaison des jetons ne répondent jamais 404, et l'absence
  // d'un événement est traitée par `removeEvent` : reste l'agenda lui-même.
  if (response.status === 404) {
    return new GoogleCalendarError(
      "L'agenda de la ressource n'existe plus dans le compte Google : choisissez-en un autre.",
      response.status,
    )
  }
  const rateLimited =
    response.status === 429 ||
    (response.status === 403 && /rateLimitExceeded|userRateLimitExceeded/.test(code))
  return new GoogleCalendarError(
    `${context} : Google a répondu ${response.status}${code ? ` (${code})` : ''}.`,
    response.status,
    rateLimited,
  )
}

type TokenResponse = {
  access_token: string
  refresh_token?: string
  scope?: string
  id_token?: string
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const response = await call(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  })
  if (!response.ok) throw await failure(response, 'Jeton Google')
  return (await response.json()) as TokenResponse
}

export function exchangeCode(
  config: GoogleConfig,
  code: string,
  codeVerifier: string,
): Promise<TokenResponse> {
  return tokenRequest({
    grant_type: 'authorization_code',
    code,
    code_verifier: codeVerifier,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
  })
}

/**
 * Ce que Google dit d'un ID client et de son code secret : `refuse` s'il ne
 * les reconnaît pas, `inconnu` s'il n'a pas pu répondre.
 */
export type ClientCheck = 'accepte' | 'refuse' | 'inconnu'

/**
 * Éprouve l'ID client et le code secret avant d'envoyer l'administrateur chez
 * Google. Sans cela, un code secret mal collé ne se verrait qu'au retour, par
 * un échec sans explication : la page de consentement ne le lit pas.
 *
 * Google n'a pas de point d'entrée pour cela. On lui présente un code
 * d'autorisation volontairement faux : il authentifie le client avant de lire
 * le code, et répond `invalid_client` si l'ID ou le secret est faux,
 * `invalid_grant` (code refusé) s'ils sont bons.
 */
export async function checkGoogleClient(config: GoogleConfig): Promise<ClientCheck> {
  let response: Response
  try {
    response = await call(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'verification-des-identifiants',
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
      }),
    })
  } catch {
    return 'inconnu'
  }
  let code: unknown
  try {
    code = ((await response.json()) as { error?: unknown }).error
  } catch {
    // Corps illisible : rien ne dit que les identifiants sont faux.
  }
  if (code === 'invalid_client') return 'refuse'
  return code === 'invalid_grant' ? 'accepte' : 'inconnu'
}

/** Jeton d'accès d'une heure, redemandé à chaque écriture : elles se comptent en unités par jour. */
export async function refreshAccessToken(config: GoogleConfig, refreshToken: string): Promise<string> {
  const tokens = await tokenRequest({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  })
  return tokens.access_token
}

export async function revokeToken(token: string): Promise<void> {
  const response = await call(REVOKE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }),
  })
  if (!response.ok) throw await failure(response, 'Révocation')
}

function jsonHeaders(accessToken: string) {
  return { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }
}

/** Crée l'agenda secondaire de l'application et rend son identifiant. */
export async function createCalendar(
  accessToken: string,
  calendar: { summary: string; timeZone: string },
): Promise<string> {
  const response = await call(`${CALENDAR_API}/calendars`, {
    method: 'POST',
    headers: jsonHeaders(accessToken),
    body: JSON.stringify(calendar),
  })
  if (!response.ok) throw await failure(response, "Création de l'agenda")
  return ((await response.json()) as { id: string }).id
}

export type GoogleCalendarEntry = { id: string; name: string; primary: boolean }

/**
 * Les agendas dont le compte est propriétaire : les seuls où
 * `calendar.events.owned` permet d'écrire. Triés comme Google les montre,
 * l'agenda principal d'abord.
 */
export async function listOwnedCalendars(accessToken: string): Promise<GoogleCalendarEntry[]> {
  const calendars: GoogleCalendarEntry[] = []
  let pageToken: string | undefined
  do {
    const url = new URL(`${CALENDAR_API}/users/me/calendarList`)
    url.search = new URLSearchParams({
      minAccessRole: 'owner',
      maxResults: '250',
      ...(pageToken ? { pageToken } : {}),
    }).toString()
    const response = await call(url.toString(), { headers: jsonHeaders(accessToken) })
    if (!response.ok) throw await failure(response, 'Liste des agendas')
    const page = (await response.json()) as {
      items?: { id: string; summary?: string; summaryOverride?: string; primary?: boolean }[]
      nextPageToken?: string
    }
    for (const item of page.items ?? []) {
      calendars.push({
        id: item.id,
        name: item.summaryOverride || item.summary || item.id,
        primary: item.primary === true,
      })
    }
    pageToken = page.nextPageToken
  } while (pageToken)
  return calendars.sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name, 'fr'))
}

function eventsUrl(calendarId: string): string {
  return `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`
}

/**
 * Écrit l'événement, qu'il existe ou non.
 *
 * Création d'abord — le cas de la validation, de loin le plus courant. Un 409
 * dit que l'identifiant est pris : validation rejouée, réservation déplacée,
 * ou événement effacé à la main dans Google. L'événement est alors remplacé en
 * entier : c'est l'application qui fait foi, pas l'agenda.
 */
export async function writeEvent(
  accessToken: string,
  calendarId: string,
  event: CalendarEvent,
): Promise<void> {
  const created = await call(eventsUrl(calendarId), {
    method: 'POST',
    headers: jsonHeaders(accessToken),
    body: JSON.stringify(event),
  })
  if (created.ok) return
  if (created.status !== 409) throw await failure(created, "Écriture dans l'agenda")
  await created.body?.cancel()

  const replaced = await call(`${eventsUrl(calendarId)}/${event.id}`, {
    method: 'PUT',
    headers: jsonHeaders(accessToken),
    body: JSON.stringify(event),
  })
  if (!replaced.ok) throw await failure(replaced, "Mise à jour dans l'agenda")
}

/**
 * Les événements d'un agenda entre deux instants, occurrences des séries
 * dépliées (ADR 094). Seuls les champs qui disent si et quand le créneau est
 * pris sont demandés (`fields`) : ni titre, ni description, ni participants
 * ne quittent Google. Le lieu sert à attribuer l'événement d'un agenda que
 * plusieurs ressources partagent.
 */
export async function listCalendarEvents(
  accessToken: string,
  calendarId: string,
  { from, to }: { from: Date; to: Date },
): Promise<GoogleEventItem[]> {
  const events: GoogleEventItem[] = []
  let pageToken: string | undefined
  do {
    const url = new URL(eventsUrl(calendarId))
    url.search = new URLSearchParams({
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      singleEvents: 'true',
      showDeleted: 'false',
      maxResults: '2500',
      fields: 'items(id,status,transparency,location,start,end),nextPageToken',
      ...(pageToken ? { pageToken } : {}),
    }).toString()
    const response = await call(url.toString(), { headers: jsonHeaders(accessToken) })
    if (!response.ok) throw await failure(response, "Lecture de l'agenda")
    const page = (await response.json()) as { items?: GoogleEventItem[]; nextPageToken?: string }
    events.push(...(page.items ?? []))
    pageToken = page.nextPageToken
  } while (pageToken)
  return events
}

/** Retire l'événement. Déjà absent (404) ou déjà supprimé (410) : l'état voulu est atteint. */
export async function removeEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
): Promise<void> {
  const response = await call(`${eventsUrl(calendarId)}/${eventId}`, {
    method: 'DELETE',
    headers: jsonHeaders(accessToken),
  })
  if (response.ok || response.status === 404 || response.status === 410) {
    await response.body?.cancel()
    return
  }
  throw await failure(response, "Suppression dans l'agenda")
}
