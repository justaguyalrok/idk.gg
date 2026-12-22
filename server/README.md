# The IDK.GG server

This small server makes bans and kicks real. It decides who may connect, checks every rank itself, and carries the chat,
the online list and private messages. A banned player has nothing to connect to, and nobody can fake an owner command.

It runs at **https://idkgg-server.idkgg.workers.dev**, and the site finds it through `IDK_SERVER` in `index.html`. Open that
address wherever people play: it should say *The IDK.GG server is running.* Where a filter blocks it, the games still work
but chat and bans do not. Leave `IDK_SERVER` blank and the site goes back to PubNub, where none of the below applies.

## Changing it, or putting it online again

It runs on [Cloudflare Workers](https://workers.cloudflare.com). The free plan is enough and needs no card.

**With Claude:** connect the Cloudflare connector to your Claude account, then ask Claude to put the server online.

**By hand**, with [Node.js](https://nodejs.org) installed, run this in the `server` folder and sign in when asked:

```bash
npx wrangler deploy
```

Bans, ranks and chat are kept when a new version goes up. It takes over within five minutes, and players reconnect by
themselves in a second or two. To try a change out first, add `--name idkgg-trial`, which makes a
separate server with nothing in it. Delete that one when you are done with it.

On another Cloudflare account the address will be different, so put the new one in `index.html`, starting with `wss://`.

## Using it

- Enter your owner code once. The site then asks you to choose new codes, because the old ones can be worked out from the
  page. Anyone else with a rank enters their code once too.
- **New owner or dev code:** `/setownercode` and `/setdevcode`. Everyone else who had that rank loses it until they enter the
  new code. Do this if somebody has it who should not.
- **Ban, kick or mute:** click the online button, then MANAGE next to a name. Or type `/ban Name 60` (minutes), or
  `/ban Name` to ban until you lift it.
- **Unban, or ban somebody who has left:** BANS & MUTES, or `/bans` and `/unban Name`.
- **Forgotten your owner code?** On Cloudflare, open the worker's Settings, then Variables and Secrets, and add a secret
  called `OWNER_CODE`. That code will always work. Then use `/setownercode` to choose a new one.

## What a ban does

| They try to | What happens |
| --- | --- |
| Refresh, or come back later | Still banned |
| Clear the browser, use a private window or another browser | Kept out as a "new player on that network" |
| Use another network | Still banned, and new players on that network are kept out too |
| Clear the browser *and* use another network | They get in as somebody new, so ban them again |

Keeping new players out also turns away anyone else who is new on the same network, such as at the same school. People who
have been before are not affected. It lasts as long as the ban, up to a week, and can be switched off under BANS & MUTES.
For the server's first month, that includes people who had only been before the server existed.

A game's own web address can still be opened directly, and somebody who blocks the server on their own computer can open
games but not chat. No server can prevent that.

## What it stores

Names, ranks, bans, the last 100 chat messages, the last 100 messages of each private conversation (for up to 30 days) and
the last 100 staff actions. Internet addresses are never stored, only a scrambled code that recognises the same network.

## What the free plan allows

One server running all day uses about 85% of a day's free running time, so do not leave a second one in use on the same
account. The rest has plenty of room: opening the site reads about 120 of the 5 million database rows allowed each day. If a
limit is ever reached, the games still open, but chat and the server's bans stop until midnight UTC.

## Checking a change

```bash
npm install --no-save miniflare@5 ws && node test.mjs
```
