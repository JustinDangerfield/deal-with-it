# Deal With It

Deal With It is a lightweight browser-based multiplayer card game inspired by classic color-matching party card games. One player hosts, shares a room code, tweaks the house rules, and starts the round once everyone is seated.

## What's new in this version

- Casino-style UI with a felt table, gold trim, stacked deck, and cleaner table layout
- Decorative logo and more card-like card designs
- Player hand staged like a live table with dealer hands holding the spread
- Win celebration overlay with confetti when someone clears the table
- More built-in rules:
  - starting hand size
  - stacking draw cards on or off
  - draw-until-playable on or off
  - **7 swaps hands**
  - **0 rotates hands**
  - custom house-rule notes

## Core features

- Host creates a room and gets a shareable code
- Up to 8 players can join in the browser
- Real-time gameplay using WebSockets
- Simple one-round win condition: first player to empty their hand wins
- Clean plain HTML, CSS, and JavaScript front end with a small Node/Express/WebSocket server

## Run locally

```bash
npm install
npm start
```

Then open:

```bash
http://localhost:3000
```

Open that URL in multiple browser tabs or on multiple devices connected to the same deployment.

## Deploy online

This app is ready to deploy as a simple Node web service on platforms like Render, Railway, Fly.io, or a VPS.

### Render example

1. Create a new **Web Service**.
2. Upload this folder or connect a repo containing it.
3. Set:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
4. Deploy.
5. Share the generated HTTPS URL with friends.

### Railway example

1. Create a new project.
2. Upload this folder or connect a repo.
3. Railway detects Node automatically.
4. Deploy and share the URL.

## Notes

- There is no account system or persistence.
- If everyone leaves a room, the room disappears.
- Custom house rules are display-only notes; the built-in toggles are the rules enforced by the server.
