# Cards — Tarot Français PWA & Moteur de Jeux de Cartes

Application web PWA de **Tarot français** (règles FFT) construite en TypeScript / Bun et jouable 100 % sans serveur sur **[vbrajon.github.io/cards](https://vbrajon.github.io/cards/)**.

## Fonctionnalités

- **Tarot 3, 4 ou 5 joueurs** (Appel au Roi, Chien/Écart, Poignées, Petit au bout, Excuse, sens anti-horaire FFT) en **10 donnes**
- **4 niveaux d'IA** (Débutant, Club, Expert, Maître) + comparaison **Duplicate IA** automatique
- **Stats & rejeu** : historique des parties complètes, détail par donne, rejeu déterministe d'une partie, d'une donne ou d'un pli
- **4 thèmes de cartes** (Classique, Constructiv, Just Type, MoMA Tokyo) & mode hors-ligne PWA
- **Moteur multi-jeux CLI** inclus (`src/games/`) : Tarot, Belote, Coinche, Manille, Dame de Pique, Rami, Gin Rami, Président, 8 Américain, Solitaire et 12 autres classiques

## Commandes

```bash
bun run web       # Builder l'UI et lancer le serveur local (http://localhost:3000)
bun run build:ui  # Recompiler le moteur navigateur (src/ui/engine.js)
bun test          # Lancer les tests
bun run cli list  # Lister les jeux disponibles en CLI
```
