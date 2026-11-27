# Poliswag Passport — Privacy Policy

Poliswag Passport is a self-hosted helper. It runs entirely on the user's own
machine and talks only to the user's own local helper process and to the
official Pokémon Trainer Club login site.

## What it handles

- **Authentication information** (Pokémon Trainer Club username and password):
  received from the user's own Dragonite instance via the local helper, used
  **only** to perform the login on `https://access.pokemon.com`, and the
  resulting login code is returned to the local helper.

## What it does NOT do

- It does **not** store credentials or login codes.
- It does **not** send any data to the developer.
- It does **not** send any data to third parties or analytics services.
- The extension and the Android app contact no remote servers other than the
  official Pokémon login site and the user's own helper.
- The helper, once a day, asks this project's public release page on GitHub which
  version is newest, so it can tell the user when an update exists. That request
  carries no account data and nothing about the user's setup; like any web request,
  GitHub sees the IP address it comes from. Set `UPDATE_CHECK=false` on the helper
  to turn it off.

## Contact

Questions: open an issue on the project repository.
