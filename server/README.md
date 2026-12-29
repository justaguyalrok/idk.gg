# The IDK.GG server

This small server makes bans and kicks real. It decides who may connect, checks every rank itself, and carries the chat,
the online list and private messages. A banned player has nothing to connect to, and nobody can fake an owner command.
It also keeps every player's money, items and settings, so they are there when the player comes back.

It runs at **https://idkgg-server.idkgg.workers.dev**, and the site finds it through `IDK_SERVER` in `index.html`. Some
networks block that address, so there is a second one, `IDK_SERVER_2`, that leads to the same server (the `door` folder).
The site tries both and remembers which one worked. Where both are blocked, the games still work and progress stays in the
browser until it can be sent, but chat and bans do not work. To see what a network blocks, open
https://justaguyalrok.github.io/idk.gg/connection-check/ on it. If an address changes, change it there too.
Leave `IDK_SERVER` blank and the site goes back to PubNub, where none of the below applies.

## Changing it, or putting it online again

It runs on [Cloudflare Workers](https://workers.cloudflare.com). The free plan is enough and needs no card.

**With Claude:** connect the Cloudflare connector to your Claude account, then ask Claude to put the server online.

**By hand**, with [Node.js](https://nodejs.org) installed, run this in the `server` folder and sign in when asked:

```bash
npx wrangler deploy
```

**Updating the site:** add 1 to the number in the first lines of `index.html` (`idkgg-page`). The server reads it from the
live site and, about 12 to 17 minutes later, turns away every copy with a lower number. They are told
so for five seconds, and then the tab closes or reloads. Leave the number alone for a small change that nobody needs to refresh for. If the site moves, change
`SITE` in both `index.html` and `worker.js`. Somebody who edits the number in their own copy can still get in.

The second address only passes connections and chat files on, so it does not need to go up again when `worker.js` changes,
only when `door/_worker.js` does. By hand, run `npx wrangler pages deploy` in the `door` folder.

Bans, ranks, chat and everybody's progress are kept when a new version goes up. It takes over within five minutes, and
players reconnect by themselves in a second or two. To try a change out first, add `--name idkgg-trial`, which makes a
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
- **Team room:** mods, devs and owners have a TEAM button on the left of the chat. Nobody else can see that room. Only
  owners can delete messages there, clear it, or lock it so that only owners can write.
- **A picture or video in an announcement:** owners only, with + in the owner panel. Or attach it in chat first, then type
  `/announcement` and any words. This also needs the original owner code to have been replaced.
- **The site's background:** owners only, with BACKGROUND in the owner panel. It is the same for everyone and stays until an
  owner changes it or takes it down. Players can turn it off for themselves in Settings. It also needs a new owner code.
- **Videos and GIFs in chat:** anyone who may send pictures can send them. Deleting the message deletes the file, and
  taking away somebody's image permission stops their videos too.
- **Reading DMs:** owners only, with READ DMS in the owner panel, once the original owner code has been replaced. The
  privacy policy tells players that owners can read them, so please leave that in. DMs sent before it said so are not
  shown.
- **Forgotten your owner code?** On Cloudflare, open the worker's Settings, then Variables and Secrets, and add a secret
  called `OWNER_CODE`. That code will always work. Then use `/setownercode` to choose a new one.

## Saved progress

A player's things are sent here every 20 seconds while they change, at every bet, and when they close the page. In the
same browser they come back by themselves. On another computer, or after the browser is cleared, the player needs their
**save code**, found under Settings. It cannot be looked up here, because only a scrambled copy is kept. A lost one is
replaced with *Make a new code* on any browser that is still signed in. Anyone who has a code *is* that player, rank
included, so staff should guard theirs.

**A code cannot bring back lost money.** It signs a browser in to the one balance the player has at that moment. The
casino does not deal until the server has the stake, a browser that is behind has to take the newer balance before it
may save, and *Import Data* leaves money and items alone. So once a player has been on the server, the casino takes no
bets while the server cannot be reached.

Only the site's own things are saved: money, casino, cookie clicker, shop, name, picture, favourites, settings and the
list of private conversations. Each game keeps its own progress, which this server cannot reach. The money is still
counted by the player's browser, so somebody who knows how to change the page itself can still cheat.

## Videos and GIFs

Small pictures travel inside the message. A video, or a GIF over 22 KB, is kept here as a file of up to 25 MB and goes when
its message does: when that is deleted, after 100 newer messages in the same room, or after 30 days. One in an announcement
goes after an hour, and the site's background stays until it is changed. The free plan gives the whole database 1 GB, and bans and saves come first, so all files together may
take 500 MB, after which the oldest go, and 2 GB may be sent in a day.

## What a ban does

| They try to | What happens |
| --- | --- |
| Refresh, or come back later | Still banned |
| Clear the browser, use a private window or another browser | Kept out as a "new player on that network" |
| Use another network | Still banned, and new players on that network are kept out too |
| Use their save code somewhere else | Still banned |
| Clear the browser *and* use another network | They get in as somebody new, so ban them again |

Keeping new players out also turns away anyone else who is new on the same network, such as at the same school. People
who have been before are not affected, and a save code lets them in on a new browser. It lasts as long as the ban, up to
a week, and can be switched off under BANS & MUTES. For the server's first month, that includes people who had only been
before the server existed.

A game's own web address can still be opened directly, and somebody who blocks the server on their own computer can open
games but not chat. No server can prevent that.

## What it stores

Names, ranks, bans, the last 100 chat messages, the last 100 messages of each DM conversation and of the team
room (for up to 30 days) and the last 100 staff actions. Also each player's saved progress, until they have been away for 400 days. Internet
addresses are never stored, only a scrambled code that recognises the same network.

## What the free plan allows

One server running all day uses about 85% of a day's free running time, so do not leave a second one in use on the same
account. The rest has plenty of room: opening the site reads about 120 of the 5 million database rows allowed each day.
Progress is held in memory and written about once a minute per player, and that stops for the day at 60,000 of the
100,000 rows the plan lets it write, so that bans always work. If a limit is ever reached, the games still open, but
chat, the casino and the server's bans stop until midnight UTC.

## Checking a change

```bash
npm install --no-save miniflare@5 ws && node test.mjs
```
