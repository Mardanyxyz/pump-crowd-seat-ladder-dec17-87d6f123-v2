// Crowd Seat Ladder entrypoint: hand the strategy to the replay shim.
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
