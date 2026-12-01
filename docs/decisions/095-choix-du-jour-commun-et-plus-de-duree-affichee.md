# ADR 095 — Un seul choix du jour pour le début et la fin, plus de durée affichée

**Date** : 2026-12-01
**Statut** : accepté — lot 1 de la recette du 01/12 (`docs/recette/2026-12-01.md`).
Complète l'ADR 087 (§ 1). Pas de migration.
Le choix marqué **à confirmer en recette** a été tranché par défaut.

## Contexte

Notes de recette : « le jour de début et le jour de fin ne se choisissent pas
de la même façon » ; « retirer les durées calculées (“Durée : 3 h”) ».

Le jour du début se choisissait par six pastilles (les six premiers jours
permis) suivies d'un calendrier « Autre date » ; le jour de fin, par un simple
calendrier (« jj/mm/aaaa »). Dans l'espace client, « Autre date » demandait en
plus un bouton « Afficher », et la page de modification d'une réservation
n'avait que le calendrier.

## Décision

1. **Un composant, `DayChoice` (`reservations/choix-jour.tsx`)**, pour le jour
   du début et le jour de fin de tous les formulaires de réservation : page
   publique, espace client (nouvelle réservation et modification), sur tous
   les produits. Même apparence, même saisie :
   - six pastilles, les six premiers jours permis, d'un geste ;
   - « Autre date », le calendrier du navigateur, seulement s'il reste des
     jours au-delà des pastilles ;
   - au clavier, la date se tape dans le calendrier ; seul un jour complet et
     dans les bornes est retenu (pendant la saisie, l'année passe par 0002,
     0020…), un jour hors bornes le dit sous le champ
     (`jours-proposes.ts`, testé).
   Dans l'espace client, le jour du début reste dans l'adresse de la page : les
   pastilles sont des liens, et « Autre date » change de page dès qu'un jour
   valable est saisi — plus de bouton « Afficher ».
2. **Plus de durée affichée** dans les formulaires de réservation : ni
   « Durée : 3 h » sous les champs de période, ni « · 3 h » dans le récapitulatif
   de la page publique, ni dans l'avis « Créneau libre » du formulaire de
   l'équipe. `periodDuration` reste pour les listes et les fiches de
   réservation, qui ne sont pas des formulaires ; le calcul du tarif et du
   devis n'en dépend pas.

**Choix par défaut, à confirmer en recette** : le contrôle retenu est celui du
jour du début (pastilles + « Autre date »), qui marche le mieux au téléphone :
de grandes cibles pour les jours proches, le calendrier natif du téléphone
pour les autres. Le formulaire de l'équipe (back-office) garde ses champs
« jour » et « heure » côte à côte, qui étaient déjà identiques pour le début et
la fin.

## Conséquences

- Le jour de fin occupe toute la largeur sous l'heure de début ; l'ordre de
  tabulation suit l'ordre visuel (heure de début, jour de fin, heure de fin).
- Une seule rangée de pastilles à faire évoluer pour tous les formulaires.
