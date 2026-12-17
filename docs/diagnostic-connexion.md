# Connexion bloquée par User.passwordHash

L’erreur Prisma P2022 indique que la relation `"User"` résolue par la connexion ne présente pas la colonne demandée. Dans ce dépôt, `20261030190000_init` crée `"passwordHash" TEXT` nullable. Le modèle attend `String?`. Une ligne avec une valeur nulle est différente d’une colonne absente. La commande `migrate deploy` exécute les migrations en attente et ne rejoue pas une migration déjà enregistrée comme terminée. Voir la [documentation Prisma](https://www.prisma.io/docs/orm/prisma-migrate/workflows/development-and-production).

## Identifier la cible sans modifier la base

Vérifier dans Render le service par son URL, le dépôt, le SHA actif, la référence de la base liée à DATABASE_URL et le schéma PostgreSQL choisi par la connexion. Ne pas copier l’URL, les identifiants, les mots de passe ni les lignes de comptes. Effectuer les contrôles avec le même schéma et les mêmes droits de lecture que l’application. Une console SQL ouverte sur une autre base ou avec un search_path différent peut donner un résultat trompeur.

Depuis le code de cette branche avec Prisma Client généré, ou dans l'image de recette, utiliser `npm run db:diagnose-auth`. Le script applique SET TRANSACTION READ ONLY et consulte le catalogue et l’historique de migration. La sortie ne contient ni compte, ni empreinte, ni chaîne de connexion. Code 0 pour les colonnes attendues et la migration initiale terminée, 1 pour un écart, 2 si la vérification n’a pas pu aboutir. Le code 0 ne garantit pas la validité des mots de passe.

Si cette branche n’est pas encore installée, voici un contrôle SQL équivalent pour les points essentiels. Exécuter uniquement sur la base identifiée et autorisée en lecture.

```sql
BEGIN READ ONLY;
SELECT current_schema() = 'public' AS public_schema,
       to_regclass('"User"') IS NOT NULL AS user_table,
       to_regclass('"_prisma_migrations"') IS NOT NULL AS migration_history,
       EXISTS (
         SELECT 1 FROM pg_catalog.pg_attribute
         WHERE attrelid = to_regclass('"User"') AND attnum > 0 AND NOT attisdropped
           AND attname = 'passwordHash' AND atttypid = 'text'::regtype
       ) AS has_password_hash_text;
COMMIT;
```

Si migration_history est vrai, vérifier également la migration initiale.

```sql
BEGIN READ ONLY;
SELECT EXISTS (
  SELECT 1 FROM "_prisma_migrations"
  WHERE migration_name = '20261030190000_init'
    AND finished_at IS NOT NULL AND rolled_back_at IS NULL
) AS initial_applied,
EXISTS (
  SELECT 1 FROM "_prisma_migrations"
  WHERE finished_at IS NULL AND rolled_back_at IS NULL
) AS failed_or_running;
COMMIT;
```

## Décider du correctif après diagnostic

- **Mauvaise cible ou mauvais schéma.** Corriger la configuration de la recette pour viser sa propre base. Ne jamais modifier les tables de la mauvaise cible.
- **Base de recette neuve, réellement vide.** Appliquer `npx prisma migrate deploy` sur cette seule base, ou laisser le conteneur de recette le faire. Contrôler ensuite le diagnostic et la connexion avec des comptes fictifs.
- **Base non vide sans historique ou migrations en erreur.** Ne pas forcer une initialisation. Comparer les tables existantes aux migrations, vérifier l’historique et la sauvegarde, puis reproduire l’écart sur une copie de recette protégée avant de choisir une reprise.
- **Migration initiale terminée, colonne absente.** Chercher une colonne historique ou une sauvegarde et vérifier son format. Une simple colonne vide ne rétablit aucun accès existant. Préserver les empreintes compatibles ou prévoir une réinitialisation sécurisée. Ne jamais déduire qu'une autre colonne contient un hash bcrypt en se fondant sur son nom.
- **Colonne présente dans la console, erreur persistante.** Recontrôler le service, la base, le schéma, la casse et les versions actives de l’image et du client Prisma.

Pour une **recette vide uniquement**, si la cible, la migration initiale et l’absence de toute autre divergence ont été confirmées, le correctif SQL isolé ci-dessous restaure la définition prévue. Il ne fait partie ni des migrations automatiques ni du démarrage. Il contrôle le nom de la base et refuse les comptes existants. Vérifier séparément l’identité du serveur Compose. Ne pas l’appliquer en production.

```sql
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $repair$
BEGIN
  IF current_database() <> 'linke_qa' OR current_schema() IS DISTINCT FROM 'public' THEN
    RAISE EXCEPTION 'Base de recette requise';
  END IF;
  LOCK TABLE public."User" IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public."User") OR NOT EXISTS (
    SELECT 1 FROM public."_prisma_migrations"
    WHERE migration_name = '20261030190000_init'
      AND finished_at IS NOT NULL AND rolled_back_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Recette non vide ou migration initiale absente';
  END IF;
  ALTER TABLE public."User" ADD COLUMN "passwordHash" TEXT;
END;
$repair$;
COMMIT;
```

Vérifier de nouveau la santé, la création d’un compte fictif, sa connexion et sa persistance après redémarrage. Refuser toute correction de production sans accord explicite et plan de restauration. Éviter reset, db push et toute modification de migrations déjà exécutées.

## Notifications et ancien client

Sur cette branche, la connexion établit le cookie HttpOnly `datasphere_session`. Le flux SSE s’ouvre sur `/api/notifications/stream` sans paramètre d’authentification. Un appel de notifications sans session valide doit recevoir 401. Une URL avec un jeton suggère un client différent ou ancien. Vérifier le SHA réellement actif et comparer dans une fenêtre privée, sans copier de jeton. Révoquer toute session exposée auprès de son émetteur. Masquer les paramètres de requête dans les journaux et exports de diagnostic.

Une ancienne installation peut continuer à demander `/sw.js`. Sur la branche de recette, ce chemin doit répondre directement en JavaScript, sans redirection vers le formulaire de connexion. Le script désinscrit uniquement son propre service worker. Il ne supprime ni cache, ni stockage local, et ne recharge pas les onglets ouverts. En test manuel, sauvegarder les brouillons, fermer les anciens onglets du site puis rouvrir le site. Un échec serveur persistant de connexion nécessite le contrôle de base de données ci-dessus.
