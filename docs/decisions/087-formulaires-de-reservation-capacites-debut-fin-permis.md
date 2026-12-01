# ADR 087 — Formulaires de réservation : capacités des salles, début et fin, dates libres, permis, fermeture

**Date** : 2026-11-27
**Statut** : accepté — lot 1 de la recette du 27/11 (`docs/recette/2026-11-27.md`).
Complète les ADR 061, 074, 076 et 084. Migration de structure (`tenants.room_layouts`).
Les choix marqués **à confirmer en recette** ont été tranchés par défaut.

## Contexte

Notes de recette : « début et fin, pas besoin de préciser la durée » ; « nombre
de personnes, configuration, équipements en premier et bloquants ; capacités
par configuration (assis, debout) » ; « objet de la réservation inutile » ;
« bureaux et camion : pas de plafond de 5 jours, pas de blocage au 30/12 » ;
« camion : permis B depuis plus de 2 ans en premier, bloquant si non » ; « un
formulaire ne se ferme qu'en cliquant sur Fermer » ; « connecté : tout est
prérempli sauf le téléphone ».

## Décision

1. **Début et fin.** Les champs de période (`periode-fields.tsx`, page
   publique, espace client, modification) disent « Jour du début », « Heure de
   début », « Jour de fin », « Heure de fin ». La durée n'est plus dans les
   options des heures : elle s'affiche, déduite, sous les champs. À la semaine
   ou au mois, la fin se choisit parmi les fins de semaine ou de mois
   (« Le ven. 11 déc. (2 semaines) »).
2. **Salles : capacité d'abord.**
   - Les **configurations** sont une liste réglable par centre
     (Réglages > Salles > « Configurations des salles », `tenants.room_layouts`,
     `[{ key, label }]`, nulle = liste par défaut). La clé naît du premier
     libellé et ne change plus : renommer garde les capacités.
   - La **capacité par configuration** se saisit sur la fiche de la salle
     (« Capacités par configuration »), dans `attributes.capacites`
     (décision 2 : pas de table par type). Vide : la salle n'offre pas cette
     configuration.
   - Les **équipements** proposés au client sont ceux que les salles déclarent
     sur leur fiche (`attributes.equipements`) : on ne propose que ce qui existe.
   - Le formulaire pose d'abord le nombre de personnes, la configuration
     (obligatoires) et les équipements, puis le jour ; seules les salles qui
     conviennent **et** sont libres ce jour-là sont proposées. Le serveur refait
     le tri (`demande-salle.ts`) : une salle qui ne convient pas est refusée.
   - Les questions « participants », « disposition » et « équipements » du
     questionnaire de la salle ne sont plus reposées : les critères les
     remplacent, sous les mêmes clés de réponse ; le devis les lit en clair.
   - Aucune salle ne convient : on le dit, on propose de modifier les critères
     ou d'**écrire à l'accueil** par un courriel prérempli (choix du
     responsable), avec son téléphone.
3. **Objet de la réservation** retiré des deux formulaires. L'intitulé de la
   réservation (planning, agenda Google) se déduit : la réponse « usage »
   (« Réunion », « Déménagement »), sinon le nom du service, puis le
   demandeur ou l'entreprise (`requestTitle`). Vérifié en aval : la note
   publique du devis (ADR 086) ne lit pas l'objet ; l'agenda lit l'intitulé,
   toujours rempli ; le devis lit les réponses.
4. **Bureaux et camion : dates libres.**
   - Le réglage « Durée maximale d'une demande en ligne » accepte **« Sans
     limite »** (rangé `0`), valeur par défaut des bureaux et du camion. Le jour
     de fin se choisit alors librement, jusqu'à un an après le début (plafond
     technique, celui des locations au mois).
   - **La butée du 30/12** : elle venait de la durée maximale (5 jours pour un
     bureau, 7 pour le camion) — le calendrier du jour de fin s'arrêtait au
     30/12 pour un début le 24/12 —, et d'une fermeture exceptionnelle comprise
     dans la période, qui la rendait indisponible en ligne. Les deux sont levées
     pour les bureaux et le camion : plus de plafond par défaut, et **une
     fermeture exceptionnelle n'interrompt plus leur location** (comme pour
     une location à la semaine ou au mois, ADR 076) ; on ne prend ni ne rend la
     ressource un jour de fermeture. Les salles gardent la règle d'avant.
     L'horizon de réservation (90 jours par défaut, Disponibilités) ne borne
     que le jour du début.
5. **Camion : permis d'abord.** La question du permis (« depuis plus de deux
   ans ») est posée avant toute autre saisie ; « non » arrête le formulaire avec
   un message et le contact de l'accueil. Le serveur refuse aussi une demande
   au « non » (`LICENCE_REFUSAL`). La question reste celle du questionnaire du
   camion : le centre peut la renommer ou la masquer.
6. **Fermeture des formulaires.** La fenêtre de réservation de la page publique
   ne se ferme plus par un clic à côté. Échap reste permis (clavier) ; si un
   champ a été modifié et la demande pas envoyée, il demande confirmation.
   `ConfirmDialog` ne se fermait déjà pas au clic sur le voile.
7. **Téléphone.** Connecté, le téléphone de « Mon compte » pré-remplit déjà la
   demande (ADR 084) ; il manquait aux comptes qui ne l'avaient jamais saisi.
   Le numéro saisi dans une demande est désormais enregistré sur les accès de
   la personne qui n'en ont pas (`fillMissingMemberPhone`) ; un numéro déjà
   enregistré n'est jamais remplacé.

## Choix par défaut — à confirmer en recette

- Configurations par défaut : Réunion, Théâtre, En U, Debout.
- Une salle dont **aucune** capacité n'est saisie reprend sa capacité générale
  pour « Réunion » (choix du responsable) ; dès qu'une capacité est saisie,
  seules les configurations saisies comptent.
- Équipements : ceux des fiches des salles, comparés sans tenir compte de la
  casse ; aucun coché = toutes les salles qui accueillent le groupe.
- « Sans limite » = un an au plus après le début.
- Fermeture exceptionnelle enjambée par les bureaux et le camion, pas par les
  salles.
- Échap avec saisie : confirmation par la fenêtre du navigateur.
- Le bouton « Fermer » (croix) ferme sans confirmation : c'est le geste voulu.

## Écarts

- Dans l'espace client, les critères de la salle se règlent dans le filtre
  « Salles » (formulaire en GET, comme le reste de la page) ; dans « Tous les
  espaces », une salle mène à ce filtre.
- Les questions « participants », « disposition », « équipements » restent
  modifiables dans Réglages > Formulaires de demande > Salle, mais ne sont plus
  posées : à masquer ou laisser, sans effet.

## Tests

`ressources/capacites.test.ts` (capacités, repli, tri croisé, critères,
configurations), `reservations/demande-salle.test.ts` (critères et réponses,
salle refusée, permis, intitulé), `durees.test.ts` (sans limite),
`periode.test.ts` (fermeture enjambée).

## Révision — recette du 01/12 (suite)

« D'abord tu choisis la salle qu'on te propose suite à tes demandes, ensuite
tu choisis la date et l'heure d'arrivée et après la date de retour. » L'ordre
des formulaires de réservation (page publique, espace client, modification par
le client) devient : les critères (salle seulement), **l'espace**, puis la
formule, **l'arrivée** (jour et heure ensemble) et **le départ** (jour et
heure). Les salles proposées sont celles qui conviennent aux critères, sans
filtre de jour : une salle sans créneau libre le jour choisi le dit (« Plus de
créneau libre ce jour-là »), avec « Voir le jour suivant » et un retour au
choix de la salle. Le jour de l'arrivée est rendu par `PeriodFields`
(`startDay`), gardé par le parent (état du formulaire, ou adresse de la page
dans l'espace client) ; les formulaires de l'espace client ne sont plus
remontés quand le jour change, pour que le focus reste sur le jour choisi. Le
back-office (`booking-form.tsx`) suivait déjà cet ordre : inchangé.
