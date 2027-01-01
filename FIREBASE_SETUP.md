# Firebase Multiplayer Setup (Free Spark Plan)

Skyline Rush uses **Firebase Authentication (Anonymous)** and **Firebase Realtime Database** for low-latency room management and 10 Hz car state sync. No paid plan is required.

## 1. Create a free Firebase project
1. Open [Firebase Console](https://console.firebase.google.com/) and create a new project (Spark / free plan).
2. Enable **Authentication → Sign-in method → Anonymous**.
3. Create a **Realtime Database** (choose a region close to your players, e.g. `asia-southeast1` for India).

## 2. Publish security rules
Copy the contents of `database.rules.json` into **Realtime Database → Rules → Publish** (or run `firebase deploy --only database`).

These rules guarantee:
- Players must be authenticated (anonymous sign-in).
- Each player can only write to their own `rooms/$code/players/$uid` node and `state`.
- Only the room host can edit room settings (`meta`), start the race, or trigger a rematch.
- If the host disconnects and is removed by `onDisconnect`, an existing player in the room can promote themselves to host.

## 3. Add environment variables
1. In **Project Settings → General → Your apps**, register a Web app and copy the config values.
2. Copy `.env.example` to `.env.local` and fill in the `VITE_FIREBASE_*` keys.
3. For Vercel deployments, add those same `VITE_FIREBASE_*` variables in **Vercel Project → Settings → Environment Variables** and redeploy.

## 4. Free-plan traffic budget
- State updates are sent at **10 Hz** (100 ms interval) with compact flat keys (`x, y, z, h, spd, str, drf, brk, t`) written only to `players/$uid/state`.
- No car-to-car collision packets are needed in v1 (`NETWORK_CONFIG.enableCollisions = false`).
- Empty rooms are deleted automatically on leave, and `onDisconnect` cleans up dropped players.
