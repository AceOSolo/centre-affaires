# ADR 088 — Unités de temps : seuils « au-delà de », phrases au client, simulateur

**Date** : 2026-11-27
**Statut** : accepté — amende l'ADR 085 (lecture des seuils). Recette du 27/11, lot 2.

## Contexte

Notes de recette : « unités de temps : durée, sens, tarif ; demi-journée =
combien ; 3 h 30, 4 h 10 ? ; décompte au passage du seuil ». L'exploitant ne
voyait nulle part, en clair, ce que vaut chaque unité ni quand on passe de
l'une à l'autre.

**Ce que faisait le site avant ce lot** (ADR 023, 061, 085) :

- l'heure vaut 60 min, la demi-journée `half_day_minutes` (4 h par défaut), la
  journée le jour entier, la semaine 7 jours, le mois un mois du calendrier
  (seulement avec la formule au mois, ADR 076) ;
- sans seuils (cas de tous les centres à ce jour), le devis prend l'unité **la
  moins chère** de la grille ; toute unité entamée au-delà de la tolérance est due ;
- avec les seuils de la migration `0027` (Réglages > Configuration), l'unité est
  imposée **à partir de** chaque seuil : avec 4 h, 4 h pile était déjà une
  journée ; la tolérance ne jouait pas sur les seuils ;
- sur plusieurs jours, une journée par jour entamé, ou la semaine si elle coûte
  moins ; les seuils ne jouent pas.

## Décision

1. **Les seuils se lisent « au-delà de »** : « jusqu'à 4 h : une demi-journée ;
   au-delà de 4 h : une journée ». 4 h pile reste une demi-journée, 4 h 01 est
   une journée. **La tolérance du centre** (minutes non comptées) s'applique
   aussi au passage d'un seuil : avec 10 min, 4 h 10 reste une demi-journée. Les
   colonnes gardent leur nom (`half_day_from_minutes`, `day_from_minutes`) ;
   leur valeur n'est pas convertie : un seuil déjà réglé bascule une minute plus
   tard qu'avant.
2. **Une journée couvre le jour entier**, quelle que soit sa longueur (choix du
   responsable, 27/11) : pas de « journée + heures en plus », qui obligerait à
   porter deux lignes sur le devis d'une réservation (prix figé, envoi à
   Dolibarr, consommations). Le « journée = 8 h » du choix par défaut n'a donc
   pas d'effet sur le calcul et n'est pas un réglage.
3. **Écran « Unités de temps »** (`/tarifs/unites`, Réglages > Tous les
   services, droit `centre.configurer`) : pour chaque unité sa durée, quand elle
   s'applique, le prix de la grille par défaut et la phrase pour le client ; au-dessus,
   la règle de passage en toutes lettres. Les durées se saisissent comme on les
   dit (« 4 h », « 4 h 30 », « 3,5 »). Les réglages correspondants quittent la
   configuration du centre, qui garde le prorata et la TVA.
4. **Phrase par unité pour le client** (`tenants.rate_unit_phrases`, JSON,
   migration `0032`) : vide, une phrase tirée des règles. Elle s'affiche sous
   chaque tarif de l'annonce publique.
5. **Simulateur** sur `/tarifs` : une ressource, un jour, une heure de début et
   une durée donnent l'unité, la quantité et le prix que le devis retiendrait,
   avec la raison (seuil, moins cher, plusieurs jours) et les autres unités
   comparées. Il passe par `quote()`, la seule fonction qui chiffre ; rien n'est
   enregistré.

## Choix par défaut, à confirmer en recette

- Les valeurs du centre restent celles d'aujourd'hui : demi-journée de 4 h,
  aucune tolérance, **aucun seuil** (l'unité la moins chère). Pour appliquer
  « jusqu'à 4 h une demi-journée, au-delà une journée », régler « Demi-journée
  jusqu'à » à 4 h (et « À l'heure jusqu'à », par exemple à 1 h).
- Les deux seuils se règlent ensemble, comme depuis l'ADR 085.
- Les prix restent ceux des grilles, et ceux de Dolibarr quand ils en viennent
  (ADR 049, ADR 085) ; l'écran affiche ceux de la grille par défaut en vigueur.

## Conséquences

- Une réservation déjà chiffrée garde son prix figé ; seuls les devis à venir
  suivent la nouvelle lecture des seuils.
- Le dépassement d'une journée en heures, s'il est voulu un jour, est une
  tranche à part : devis de réservation sur plusieurs lignes.
