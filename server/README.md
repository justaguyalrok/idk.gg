# The IDK.GG server

This small server makes bans and kicks real. It decides who may connect, checks every rank itself, and carries the chat,
the online list and private messages. A banned player has nothing to connect to, and nobody can fake an owner command.

While `IDK_SERVER` in `index.html` is blank, none of this is used and the site runs on PubNub as before.

## Putting it online

It runs on [Cloudflare Workers](https://workers.cloudflare.com). The free plan is enough and needs no card.

**With Claude:** connect the Cloudflare connector to your Claude account, then ask Claude to put the server online.

**By hand**, with [Node.js](https://nodejs.org) installed, run this in the `server` folder and sign in when asked:

```bash
npx wrangler deploy
```

Either way you get an address such as `https://idkgg-server.your-name.workers.dev`. Open it in a browser wherever people
play. It should say *The IDK.GG server is running.* If a school blocks it, chat and bans will not work there.

Then put the address in `index.html`, starting with `wss://`:

```js
const IDK_SERVER = 'wss://idkgg-server.your-name.workers.dev';
```

## Using it

- Enter your owner code once. The site then asks you to choose new codes, because the old ones can be worked out from the
  page. Anyone else with a rank enters their code once too.
- **Ban, kick or mute:** click the online button, then MANAGE next to a name. Or type `/ban Name 60` (minutes), or
  `/ban Name` to ban until you lift it.
- **Unban, or ban somebody who has left:** BANS & MUTES, or `/bans` and `/unban Name`.
- **Forgotten your owner code?** On Cloudflare, open the worker's Settings, then Variables and Secrets, and add a secret
  called `OWNER_CODE`. That code will always work.

## What a ban does

| They try to | What happens |
| --- | --- |
| Refresh, or come back later | Still banned |
| Clear the browser, use a private window or another browser | Kept out as a "new player on that network" |
| Use another network | Still banned, and new players on that network are kept out too |
| Clear the browser *and* use another network | They get in as somebody new, so ban them again |

Keeping new players out also turns away anyone else who is new on the same network, such as at the same school. People who
have been before are not affected. It lasts as long as the ban, up to a week, and can be switched off under BANS & MUTES.

A game's own web address can still be opened directly. No server can prevent that.

## What it stores

Names, ranks, bans, the last 100 chat messages, the last 100 messages of each private conversation (for up to 30 days) and
the last 100 staff actions. Internet addresses are never stored, only a scrambled code that recognises the same network.

## Checking a change

```bash
npm install --no-save miniflare@5 ws && node test.mjs
```
