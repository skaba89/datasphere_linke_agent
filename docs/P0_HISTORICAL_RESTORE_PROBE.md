# P0 — Préqualification de sauvegarde historique (sans Render)

Le script n'accepte qu'une archive PostgreSQL au format custom de provenance fiable, avec SHA-256 attendu fourni indépendamment. Il exige un Docker local et l'image postgres:16 déjà téléchargée, vérifie le hash, inspecte le TOC, crée un conteneur neuf sans réseau, sans port publié, sans bind mount et sans credential de production. Il restaure dans recovery_probe avec limites de ressources et supprime le conteneur/volume provisoires en fin de contrôle. Aucune connexion DATABASE_URL ni modification du fichier source. Un dump SQL texte, un hash incorrect ou une archive incompatible est refusé. Ne jamais utiliser un dump non fiable.

Depuis le dépôt avec le client Prisma généré :
```bash
bash scripts/historical-restore-check.sh /chemin/prive/ancienne-base.dump SHA256_ATTENDU
```

Conserver le hash original à part. Ne pas transmettre la sauvegarde, des secrets ou des données personnelles dans Git. Le rapport affiche uniquement le SHA, les compteurs des tables métier connues, le résultat de comparaison du ledger et les tables/colonnes attendues manquantes. La sortie 0 signifie seulement que la restauration isolée et les métadonnées attendues correspondent. La sortie 3 exige investigation (ledger absent, migration en attente, incompatibilité, restauration en échec). Rien n'est baseliné ou migré par ce script. Les contraintes, index, contenu métier, écarts de types, intégrité des relations, réconciliation des écritures et bascule doivent être qualifiés séparément. productionReady reste toujours false.

CI : une archive générée par pg_dump de datasphere_test est restaurée dans un second conteneur sans réseau. Test négatif de hash et tests du rapport. Ceci ne prouve pas l'archive historique réelle, qui n'est pas fournie. PostgreSQL 16, 2 Gio de mémoire conteneur, 10 minutes max de restauration : adapter dans une recette approuvée si la sauvegarde dépasse ces limites.
