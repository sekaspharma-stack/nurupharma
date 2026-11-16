# PharmaSys — fabriquer et publier l'APK Android

L'APK est une « enveloppe » Android autour du site PharmaSys. Il se fabrique gratuitement avec PWABuilder, sans installer Android Studio. Une fois l'APK dans le dépôt, la page `telecharger.html` le propose au téléchargement.

## 1. Publier le site
1. Dans GitHub : **Settings → Pages → Source : GitHub Actions**.
2. Envoyer (push) ces fichiers sur la branche `main` et attendre que l'onglet **Actions** affiche une coche verte.
3. Vérifier que ces adresses s'ouvrent (pas d'erreur 404) :
   - `https://nurupharma865-svg.github.io/nurupharma/`
   - `https://nurupharma865-svg.github.io/nurupharma/manifest.webmanifest`
   - `https://nurupharma865-svg.github.io/nurupharma/telecharger.html`

## 2. Fabriquer l'APK
1. Aller sur **pwabuilder.com** et coller l'adresse du site (`.../nurupharma/`), puis **Start**.
2. Cliquer sur **Package for stores → Android**.
3. Laisser les options par défaut. Choisir un identifiant de package (par exemple `com.nurupharma.pharmasys`) et **créer une nouvelle clé de signature**.
4. Télécharger le dossier zip généré.
5. **Garder précieusement** le fichier `signing.keystore` et ses mots de passe (hors du dépôt GitHub, jamais publics). Sans cette clé, les prochaines versions ne pourront pas mettre à jour l'application installée.
6. Dans le zip, prendre le fichier `.apk` signé et le renommer **`PharmaSys.apk`**.

## 3. Mettre l'APK en ligne
1. Dans le dépôt GitHub : **Add file → Upload files**, déposer `PharmaSys.apk` **à la racine** (à côté de `index.html`), puis **Commit**. (Le navigateur limite l'envoi à 25 Mo ; un APK PWABuilder fait quelques Mo.)
2. Attendre la fin de l'onglet **Actions**.
3. Ouvrir `.../telecharger.html` sur un téléphone Android : le bouton doit afficher la taille et la date de mise en ligne.

## 4. Mises à jour
- Les changements du site (nouveau `index.html`, nouvelles fonctions) arrivent **sans refaire l'APK** : l'application charge le site.
- Refaire l'APK seulement pour changer le nom, l'icône ou l'identifiant. Garder le même identifiant de package et la même clé de signature, puis remplacer `PharmaSys.apk` dans le dépôt.

## 5. À savoir
- **Barre d'adresse visible** : sur un site hébergé à `nurupharma865-svg.github.io/nurupharma/`, Android ne peut pas valider le lien entre le site et l'application (le fichier `assetlinks.json` doit être à la racine du domaine). L'application s'ouvre alors avec une petite barre en haut. Pour la supprimer, il faut un nom de domaine à soi, ou un dépôt nommé `nurupharma865-svg.github.io`, puis y publier `/.well-known/assetlinks.json` fourni par PWABuilder.
- **Avertissements Android** : l'application ne vient pas du Play Store, donc Chrome et Play Protect demandent une confirmation à l'installation. C'est normal.
- **iPhone** : pas d'APK. Ouvrir le site dans Safari → Partager → Sur l'écran d'accueil.
- **Dépôt public** : le fichier APK est téléchargeable par toute personne qui connaît l'adresse. L'accès aux données reste protégé par la connexion et Supabase.
