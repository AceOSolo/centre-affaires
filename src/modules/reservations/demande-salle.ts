import {
  criteriaAnswers,
  describeRoomCriteria,
  parseRoomCriteria,
  roomEquipment,
  roomMismatch,
  withoutCriteriaQuestions,
  type RoomCriteria,
  type RoomForCriteria,
  type RoomLayout,
} from '../ressources/capacites.ts'
import type { ResourceType } from '../ressources/schema.ts'
import { describeAnswers, parseAnswers, type Answers, type AnswerSource, type DescribedAnswer, type Questionnaire } from './questionnaires.ts'

/**
 * Réponses d'une demande, relues par le serveur (ADR 074, ADR 087) : pour une
 * salle, d'abord ses critères (personnes, configuration, équipements), puis
 * les autres questions de son formulaire ; pour les autres ressources, les
 * questions seules. La salle doit convenir aux critères : le formulaire ne
 * propose que celles-là, mais il peut mentir.
 *
 * Module pur, éprouvé par `demande-salle.test.ts`.
 */

export type RequestAnswers =
  | { ok: true; answers: Answers; describedAnswers: DescribedAnswer[]; criteria?: RoomCriteria }
  | {
      ok: false
      /** Critères de la salle refusés, par nom de champ (`salle.personnes`…). */
      criteriaErrors?: Record<string, string>
      /** La salle ne convient pas aux critères. */
      mismatch?: string
      /** La demande ne peut pas aboutir en ligne : permis du camion refusé. */
      blocked?: string
      /** Réponses aux questions refusées, par nom de question. */
      answerErrors?: Record<string, string>
      answers?: Answers
    }

export const ROOM_MISMATCH_MESSAGE =
  'Cette salle ne convient pas au nombre de personnes, à la configuration ou aux équipements demandés. Choisissez parmi les salles proposées.'

/**
 * Question du permis du camion (ADR 087) : posée la première, avant toute
 * autre saisie ; « non » arrête la demande, ici comme à l'écran.
 */
export const LICENCE_QUESTION = 'permis'

export const LICENCE_REFUSAL =
  'La location d’un véhicule demande un conducteur titulaire du permis B depuis plus de deux ans. Nous ne pouvons pas donner suite à cette demande en ligne.'

/** La question du permis, si le formulaire du camion la pose encore. */
export function licenceQuestion(resourceType: ResourceType, questionnaire: Pick<Questionnaire, 'questions'>) {
  return resourceType === 'vehicule'
    ? questionnaire.questions.find((question) => question.name === LICENCE_QUESTION && !question.hidden)
    : undefined
}

/**
 * Les questions de l'étape « Votre besoin » : sans les critères d'une salle,
 * posés avant, ni le permis du camion, posé en premier.
 */
export function askedQuestionnaire<Q extends Pick<Questionnaire, 'questions'>>(resourceType: ResourceType, questionnaire: Q): Q {
  if (resourceType === 'salle') return withoutCriteriaQuestions(questionnaire)
  if (resourceType === 'vehicule') {
    return { ...questionnaire, questions: questionnaire.questions.filter((question) => question.name !== LICENCE_QUESTION) }
  }
  return questionnaire
}

export function readRequestAnswers(input: {
  resource: RoomForCriteria & { resourceType: ResourceType }
  questionnaire: Pick<Questionnaire, 'questions'>
  formData: AnswerSource
  layouts: readonly RoomLayout[]
  today: string
}): RequestAnswers {
  const { resource, formData, layouts, today } = input
  // Le permis reste une réponse du camion : il se relit avec les autres.
  const questionnaire = resource.resourceType === 'salle' ? withoutCriteriaQuestions(input.questionnaire) : input.questionnaire
  const parsed = parseAnswers(questionnaire, formData, { today })
  if (resource.resourceType !== 'salle') {
    if (licenceQuestion(resource.resourceType, questionnaire) && parsed.answers[LICENCE_QUESTION] === false) {
      return { ok: false, blocked: LICENCE_REFUSAL, answers: parsed.answers }
    }
    return Object.keys(parsed.errors).length > 0
      ? { ok: false, answerErrors: parsed.errors, answers: parsed.answers }
      : { ok: true, answers: parsed.answers, describedAnswers: describeAnswers(questionnaire, parsed.answers) }
  }
  // Les équipements demandés sont ceux de la salle choisie : un autre ne peut pas lui convenir.
  const criteria = parseRoomCriteria(formData, layouts, roomEquipment(resource))
  if (!criteria.ok) {
    const onlyEquipment = Object.keys(criteria.errors).every((field) => field.endsWith('equipements'))
    return onlyEquipment
      ? { ok: false, mismatch: ROOM_MISMATCH_MESSAGE, answers: parsed.answers }
      : { ok: false, criteriaErrors: criteria.errors, answers: parsed.answers }
  }
  if (roomMismatch(resource, criteria.criteria, layouts)) return { ok: false, mismatch: ROOM_MISMATCH_MESSAGE, answers: parsed.answers }
  if (Object.keys(parsed.errors).length > 0) return { ok: false, answerErrors: parsed.errors, answers: parsed.answers }
  return {
    ok: true,
    criteria: criteria.criteria,
    answers: { ...criteriaAnswers(criteria.criteria), ...parsed.answers },
    describedAnswers: [...describeRoomCriteria(criteria.criteria, layouts), ...describeAnswers(questionnaire, parsed.answers)],
  }
}

/** Longueur d'un intitulé de réservation déduit. */
export const DERIVED_TITLE_MAX = 120

/**
 * Intitulé de la réservation, qui ne se saisit plus (ADR 087) : ce que les
 * réponses disent déjà — l'usage (« Réunion », « Déménagement »), sinon le
 * service —, suivi du demandeur. C'est ce que lisent le planning et l'agenda.
 */
export function requestTitle(describedAnswers: readonly DescribedAnswer[], service: string, requester: string): string {
  const usage = describedAnswers.find((answer) => answer.name === 'usage')?.value.trim()
  const who = requester.trim()
  return [usage || service, who].filter(Boolean).join(' — ').replace(/\s+/g, ' ').slice(0, DERIVED_TITLE_MAX)
}
