/* A second address for the same server, for networks that block the first one. It keeps nothing and decides nothing:
   it hands each connection to the one in ../worker.js, so bans, ranks and saves are the same through either. */
export default {
  async fetch(request, env) {
    // Bans need to know which network somebody is on, so without that nobody comes in this way.
    const known = env.HUB && request.headers.get('CF-Connecting-IP');
    const { pathname } = new URL(request.url);
    const wanted = (pathname === '/ws' && request.headers.get('Upgrade') === 'websocket') || (request.method === 'GET' && pathname.startsWith('/file/'));
    if (known && wanted) {
      return env.HUB.get(env.HUB.idFromName('main')).fetch(request);
    }
    return new Response(known ? 'The IDK.GG server is running.\n' : 'This door is not connected to the server.\n', {
      status: known ? 200 : 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' },
    });
  },
};
