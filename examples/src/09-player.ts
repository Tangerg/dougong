// A player asks its sources for every track anew, and a new track ends the one before.
import { setImmediate } from 'node:timers/promises';
import { signal, type Readable } from '@dougongjs/reactive';
import {
  createHost,
  definePlugin,
  install,
  isCancellationReason,
  type ChildLifetime,
} from 'dougong';
import { extensionPoint, service } from 'dougong/contracts';

interface Source {
  // How well it can play the track. Zero means not at all.
  score(track: string): number;
  play(track: string, signal: AbortSignal): Promise<void>;
}
interface Player {
  readonly current: Readable<string>;
  play(track: string): Promise<void>;
}
const Sources = extensionPoint<Source>('examples/sources');
const Player = service<Player>('examples/player');

const player = definePlugin({
  name: 'player',
  requires: { sources: Sources },
  provides: { player: Player },
  setup({ dependencies: { sources }, lifetime }) {
    const [current, setCurrent] = signal('silence');
    let playback: ChildLifetime | undefined;

    async function play(track: string) {
      const previous = playback;
      const own = (playback = lifetime.child(track));
      try {
        await own.track(async (signal) => {
          await previous?.dispose();
          signal.throwIfAborted();
          const [best] = sources
            .get()
            .map((entry) => ({ entry, score: entry.value.score(track) }))
            .toSorted((a, b) => b.score - a.score);
          if (!best?.score) throw new Error(`Nothing can play '${track}'`);
          await sources.use(best.entry, (source) => {
            setCurrent(`${track} from ${best.entry.installation}`);
            return source.play(track, signal);
          });
        });
      } catch (error) {
        // The next track ended this one.
        if (!isCancellationReason(own.signal, error)) throw error;
      }
    }
    return { player: { current, play } };
  },
});

// Plays until the track is over. The library knows the short ones.
const source = (score: (track: string) => number) =>
  definePlugin({
    name: 'source',
    setup({ contributions }) {
      contributions.add(Sources, 'source', {
        score,
        async play(track, signal) {
          if (!track.startsWith('endless')) return;
          await new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason)),
          );
        },
      });
    },
  });

const host = createHost();
await host.apply(
  await host.plan([
    install('player', { plugin: player }),
    install('library', { plugin: source((track) => (track.startsWith('endless') ? 0 : 1)) }),
  ]),
);
await host.start();
host.use(Player, ({ current }) => current.subscribe(() => console.log(current.get())));
const play = (track: string) => host.use(Player, (borrowed) => borrowed.play(track));

await play('intro');
await play('endless rain').catch((error: Error) => console.log(error.message));
// The player reads its sources when it plays, so it keeps running when one is added.
await host.apply(await host.plan([install('radio', { plugin: source(() => 2) })]));
const rain = play('endless rain');
await setImmediate();
await play('outro');
await rain;
await host.stop();

// Output:
// intro from library
// Nothing can play 'endless rain'
// endless rain from radio
// outro from radio
