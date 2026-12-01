# ADR 100 — Réglages : rangés par sujet, épurés, avec une recherche

**Date** : 2026-12-01
**Statut** : accepté — recette du 01/12, lot 6 (`docs/recette/2026-12-01.md`).
Amende l'ADR 082 (§ Réglages par service) : le groupe « Tous les services » de
la page Réglages est remplacé par trois groupes nommés par leur sujet. Sans
migration. Les choix marqués *à confirmer en recette* ont été faits par défaut.

## Contexte

Note de recette : la page Réglages, « c'est un merdier pas possible ». Elle
comptait 33 cartes en 7 groupes. Les groupes de produits (Salles, Bureaux…)
étaient lisibles, mais « Tous les services » mêlait neuf écrans sans rapport
(prix, horaires, alertes, espace client), et « Le centre » mêlait l'identité,
l'équipe, le CRM et les indicateurs. Les phrases faisaient deux à trois lignes
chacune, en cartes de trois colonnes : la page se lisait en défilant.

## Décision

### 1. Rangement

- **Les groupes de produits restent** (Salles, Bureaux, Domiciliation,
  Véhicule, Matériel, dans l'ordre du menu), avec leurs seuls réglages :
  formulaire de demande, modèle d'état des lieux, et pour la domiciliation
  le courrier, les pièces et le contrat.
- **« Tous les services » est coupé en trois groupes par sujet**, parce que
  l'exploitant cherche « où je change un prix », pas « ce qui sert à tous les
  services » :
  - **Prix et offres** : Tarifs, Unités de temps, Offres, Services à la carte ;
  - **Horaires et réservation** : Horaires et fermetures, Règles de
    réservation en ligne, Agendas Google ;
  - **Courriels et espace client** : Alertes des demandes, Logo et signature
    des courriels (déplacé depuis « Le centre »), Cloche de l'espace client,
    Dépenses dans l'espace client.
- **Le centre** : Identité du centre, Équipe, Connexion au CRM, Indicateurs.
- L'encart « Courriels » (envoi configuré ou non, ADR 059) reste en bas de la
  page entière.

### 2. Libellés

Renommés pour dire ce qu'on y trouve : « Configuration » → **« Identité du
centre »** ; « Services » → **« Services à la carte »** (le mot « services »
désignait aussi les produits) ; « Configurations des salles » →
**« Dispositions des salles »** ; « Expéditeurs proposés » → **« Expéditeurs
du courrier »**. Chaque phrase tient en une ligne (70 signes au plus, vérifié
par `sections.test.ts`).

**Pas de doublon supprimé** : « Horaires et fermetures » et « Règles de
réservation en ligne » ouvrent la même page à deux endroits, de même
« Identité du centre » et « Logo et signature des courriels » ; ce sont deux
sujets qu'on cherche séparément, chacun mène droit à sa partie.

### 3. Page épurée

Une carte par groupe, sur deux colonnes en grand écran, une ligne par réglage
(libellé, puis sa phrase en petit). Pas de groupes repliables : avec une
recherche et une page qui tient sur un écran, replier cacherait des réglages
sans rien faire gagner. *À confirmer en recette.*

### 4. Recherche

- Un champ « Chercher un réglage » en tête de la page, avec son label
  visible. Le filtre s'applique à la frappe ; Échap vide le champ.
- Chaque mot tapé doit se trouver, même en morceau, dans le libellé, la
  phrase, les **mots-clés** (champ `motsCles` des réglages : « mail »,
  « TVA », « Kbis », « Dolibarr »…) ou le titre du groupe ; sans tenir compte
  des majuscules ni des accents (`recherche.ts`, testé dans
  `recherche.test.ts`).
- Le nombre trouvé est annoncé (`role="status"`, `aria-live`) ; sans
  résultat, la page dit quel mot essayer et propose « Effacer la recherche »,
  qui rend la main au champ.
- La recherche vaut pour la page Réglages seulement, pas pour toute
  l'application. *À confirmer en recette.*

### 5. Menu inchangé

La consigne du lot demandait que chaque rayon garde sa ligne « Réglages ». Ces
lignes ont été retirées le 17/11 (ADR 082 amendé : une seule entrée
« Réglages » en bas du menu), et `menu.test.ts` le vérifie : le menu n'est
pas touché. L'adresse `/reglages?produit=…` (réglages d'un seul produit)
marche toujours, avec la recherche.

## Signalé, pas supprimé

- **Indicateurs** n'est pas un réglage (on y consulte l'activité) ; il reste
  sous « Le centre » faute d'autre place au menu, à déplacer si le
  responsable le souhaite.

## Conséquences

- Ajouter un réglage : une ligne dans `reglagesLinks` avec son `service`
  (un produit, `prix`, `reservation`, `clients` ou `centre`), une phrase
  courte et des `motsCles` si le mot que l'exploitant tapera n'est pas dans
  le libellé.
