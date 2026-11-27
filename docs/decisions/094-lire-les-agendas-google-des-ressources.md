# ADR 094 — Lire les agendas Google des ressources

**Date** : 2026-11-27
**Statut** : accepté — recette du 27/11, lot 8. Amende les ADR 014 et 072
(« sens unique » ne vaut plus). Les choix par défaut marqués « à confirmer en
recette » sont à valider par le responsable produit.

## Contexte

Le site écrit ses réservations confirmées dans l'agenda Google de chaque
ressource reliée (ADR 014, 072), mais ne lit rien : un créneau pris
directement dans Google reste libre sur le site, et peut y être réservé une
seconde fois. Note de recette : « le calendrier ne fait qu'écrire, il ne lit
pas ».

## Décision

### 1. Les créneaux pris dans Google sont des indisponibilités du site

Le site lit les événements des agendas reliés, **sur les 6 prochains mois**
(à confirmer en recette), et pose pour chaque créneau occupé une
indisponibilité dans `bookings` : `kind = 'unavailability'`, titre
« Occupé (Google) », colonne `from_google` vraie (seule une indisponibilité
peut l'être, contrainte `bookings_from_google_kind`).

Placées dans `bookings`, elles passent sous le trigger anti-chevauchement
(décision 3) : planning, formulaires de l'équipe, de l'espace client et de la
page publique les voient sans code de plus, et **la base refuse** toute
réservation sur un créneau pris dans Google. Aucune vérification en code ne
remplace le trigger.

Ne bloquent rien :

- un événement marqué **« Disponible »** dans Google (`transparency:
  transparent`, à confirmer en recette) ;
- un événement annulé ;
- un événement **écrit par le site** : son identifiant est dérivé d'une
  réservation (32 caractères hexadécimaux, ADR 014), ce qu'aucun identifiant
  généré par Google ne produit.

Un événement « toute la journée » occupe la journée, de minuit à minuit à
l'heure du centre. Les occurrences d'une série Google sont lues une à une.

### 2. Rien de l'événement n'est copié

La requête à Google ne demande que l'identifiant, le statut, la
disponibilité, le lieu, le début et la fin (`fields=`) : ni titre, ni
description, ni participants ne quittent Google. En base, seuls le début et
la fin sont gardés. Le registre des traitements (T8) est mis à jour.

### 3. Agenda partagé par plusieurs ressources

Plusieurs ressources peuvent partager un agenda (« Autre Salle », ADR 072).
Un événement dont le **lieu nomme** une ou plusieurs de ces ressources
(casse et accents ignorés — le site y écrit déjà le nom de la ressource)
n'occupe qu'elles. Sans nom reconnu, il les occupe **toutes** : un créneau pris
qu'on ne sait pas attribuer reste pris (à confirmer en recette).

### 4. Conflit : la réservation du site n'est jamais touchée

Un créneau Google peut tomber sur une réservation déjà posée sur le site
(événement saisi dans Google après coup). La lecture :

- ne modifie, ne déplace, n'annule **jamais** la réservation ;
- bloque le reste du créneau Google, autour d'elle et de toute autre
  occupation (le trigger refuserait un chevauchement) ;
- note le conflit dans `google_calendar_conflicts` (la réservation ou le
  contrat, et la période qui chevauche).

« Aujourd'hui » montre ces conflits à l'équipe dans un encart
`--statut-conflit`, avec icône et libellé « Conflit avec Google Agenda », et
la ligne de la réservation dans le planning du jour dit « Conflit — pris dans
Google Agenda ». Une indisponibilité posée à la main par l'équipe n'est pas un
conflit : le créneau est bloqué de toute façon.

Entre la lecture et l'écriture, une réservation peut être posée sur le site :
le trigger refuse alors l'indisponibilité (`CA000`). Le refus est
**journalisé** (journal du serveur, et « Échec de la dernière lecture » dans
l'espace des agendas) et la lecture continue ; la suivante voit le conflit.
Une lecture n'échoue jamais pour un chevauchement.

`google_calendar_conflicts` est l'état de la dernière lecture, pas une
histoire : chaque lecture remplace les conflits de la ressource lue. Comme la
connexion (ADR 014), c'est un reflet de Google : suppression physique,
exception assumée à la décision 6.

### 5. Chaque lecture aligne, sans rien perdre

Pour chaque ressource reliée, la lecture compare les créneaux occupés dans
Google aux indisponibilités « Occupé (Google) » déjà posées : elle annule
celles qui n'ont plus lieu d'être (événement supprimé, déplacé, passé en
« Disponible ») — annulation, pas suppression — et pose celles qui manquent.
Un agenda **illisible** (Google en panne, agenda supprimé) garde les créneaux
de la lecture précédente : une panne de Google ne libère rien.

Une ressource qui quitte son agenda, ou une déconnexion du compte, libère ses
créneaux à venir venus de Google.

### 6. Quand le site lit

| Moment | Comment |
| --- | --- |
| Ouverture du planning (jour, semaine, mois), de « Aujourd'hui », du formulaire de réservation de l'équipe, de celui de l'espace client et de la page d'accueil publique | Lecture si la précédente a plus de **5 minutes**, attendue au plus **3 secondes** : Google lent ne retient pas la page, qui s'affiche avec la lecture précédente |
| Enregistrement des agendas des ressources | Lecture immédiate, après la réponse |
| Tâche planifiée du serveur, **toutes les 15 minutes** | `POST /api/maintenance/agenda-google` (jeton `MAINTENANCE_TOKEN`), crontab dans `infra/serveur/README.md` |

Une seule lecture à la fois par centre : deux pages ouvertes ensemble n'en
lancent pas deux. L'heure de la dernière lecture et son dernier échec sont
montrés dans l'espace des agendas (`last_read_at`, `last_read_error`).

### 7. Aucune autorisation nouvelle

`calendar.events.owned` (ADR 072) permet déjà de lire les événements des
agendas dont le compte est propriétaire ; `calendar.app.created`, ceux des
agendas créés par le site. Pas de reconnexion à faire.

## Justification

**Pourquoi dans `bookings` plutôt qu'une table à part.** Toutes les vues de
disponibilité et le trigger lisent `bookings`. Une table à part demanderait de
reprendre chaque calcul de disponibilité, et d'étendre le trigger, pour le
même résultat. Une indisponibilité existe déjà pour « la ressource est prise,
ce n'est pas une réservation ».

**Pourquoi retirer les occupations du site du créneau Google, plutôt
qu'échouer.** Le trigger refuserait le créneau entier ; le centre perdrait le
blocage de la partie libre. Découper garde la décision 3 intacte (aucune
ligne qui chevauche) et bloque tout ce qui peut l'être.

**Pourquoi une attente bornée à l'ouverture.** Sans lecture à l'ouverture,
un créneau pris dans Google il y a 2 minutes apparaîtrait libre jusqu'à la
tâche suivante. Sans borne, une panne de Google rendrait le planning
inutilisable. 5 minutes entre deux lectures limitent les appels à Google ;
la tâche de 15 minutes couvre les heures où personne n'ouvre le site.

## Conséquences

- Une indisponibilité « Occupé (Google) » annulée ou modifiée à la main sur le
  site est rétablie à la lecture suivante : **pour libérer le créneau, le
  supprimer dans Google** (ou le marquer « Disponible »).
- Un événement saisi dans Google sur une réservation du site n'est plus
  silencieux : il apparaît dans « Aujourd'hui » jusqu'à ce que l'un des deux
  soit déplacé.
- Au-delà de 6 mois, Google n'est pas lu : une demande lointaine peut
  tomber sur un créneau pris dans Google. Elle apparaîtra en conflit quand
  elle entrera dans la fenêtre.
- Mise en ligne : appliquer la migration, puis ajouter la ligne de crontab
  (`infra/serveur/README.md`, « Lecture des agendas Google »).

## Alternatives écartées

**Notifications push de Google (`events.watch`).** Instantanées, mais
exigent une adresse publique vérifiée, un renouvellement des abonnements
chaque semaine et une resynchronisation en cas de perte : beaucoup de
mécanique pour gagner quelques minutes sur la lecture planifiée.

**`freeBusy`.** Ne rend que des plages occupées, sans distinguer les
événements écrits par le site (qui deviendraient des conflits avec leur
propre réservation) ni le lieu, et demande une autorisation de plus.

**Copier le titre de l'événement.** Plus parlant pour l'équipe, mais il
contient souvent un nom de personne : contraire à la minimisation (ADR 014).
