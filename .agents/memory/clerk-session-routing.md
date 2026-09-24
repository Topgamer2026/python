---
name: Clerk session routing
description: Durable requirements for keeping managed Clerk web sessions visible across OAuth returns and page refreshes.
---

Managed Clerk sessions are browser-persisted, but the app must connect Clerk's `routerPush` and `routerReplace` callbacks to the active client router and wait for `isLoaded` before rendering signed-out UI.

**Why:** Without router synchronization, OAuth callback navigation can diverge from the app router; without the loading guard, a valid session can be mistaken for a signed-out account during refresh.

**How to apply:** Preserve these two behaviors whenever the web router or Clerk provider wiring is changed.