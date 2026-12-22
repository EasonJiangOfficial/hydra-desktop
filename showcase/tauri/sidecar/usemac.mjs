import { z } from 'zod';
import { createFreefallPlanner } from './freefall-plan.mjs';

export const USE_MAC = 'use_mac';
const unavailable = 'Freefall could not do that on the screen';

export function macTool({ planner = createFreefallPlanner, tools, execute, current, onResult, ...options }) {
  return {
    name: USE_MAC,
    description: 'Do something on this Mac: open or bring forward an app, a website or a page inside Hydra, press, type, scroll, switch tabs, close or minimise a window. It finds the window or tab itself, even behind another. Give one plain instruction with the exact names. Use it right away when asked for anything on the screen. Never say something is done unless this returned ok.',
    parameters: z.object({ task: z.string().min(1).max(500), app: z.string().max(60).optional() }),
    timeoutMs: 5 * 60_000,
    execute: async ({ task, app }, ctx) => {
      const reasons = [], done = [];
      const plan = planner({ ...options, local: { ...options.local, tools },
        log: (phase, early, why) => { if (why) reasons.push(why); options.log?.(phase, early, why); } });
      const result = await plan({
        text: task, within: app?.trim() || undefined, screen: true, signal: ctx.signal, previous: [],
        current: () => !ctx.signal.aborted && current(), committed: () => !ctx.signal.aborted, final: Promise.resolve(true),
        execute: async (action, words, signal) => {
          const answer = await execute(action, { ...ctx, signal });
          done.push(action.name);
          return answer;
        },
      });
      ctx.signal.throwIfAborted();
      if (!result) throw new Error(`${unavailable} (${reasons.at(-1) ?? 'no window it can use'}). Nothing was changed. Say what stopped it and offer the next step.`);
      if (result.failed) throw new Error(`${result.reply} ${done.length ? 'Some steps ran, so check before trying again.' : 'Nothing was changed.'}`);
      onResult?.(result);
      return `ok: ${result.reply}`;
    },
  };
}
