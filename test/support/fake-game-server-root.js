import { startGameServer as startFake } from './fake-game-server.js';

const root = new URL(import.meta.url).searchParams.get('root');

// game.js imports these beside startGameServer; the query keeps the swap from reaching this import
export const { readLines, send } = await import(new URL('lib/game-server.js?real', root).href);
export const startGameServer = (options) => startFake(options, root);
