import {
  asyncDisposeSymbol,
  createHost,
  definePlugin,
  isCancellationReason,
  type CancellationSignal,
  type ChildLifetime,
  type ContributionEntry,
} from "dougong";
import { event, extensionPoint, service } from "dougong/contracts";
import { createPlatform, memoryLoader, allowPermissions } from "@dougongjs/platform";
import { signal, type Signal } from "@dougongjs/reactive";
import type { ExampleResult } from "./example.ts";

interface Track {
  readonly query: string;
  readonly uri: string;
  readonly source: string;
}

interface AudioOutput {
  play(uri: string, signal: CancellationSignal): Promise<void>;
}

interface MediaSource {
  readonly id: string;
  score(query: string): number;
  resolve(query: string, signal: CancellationSignal): Promise<string>;
}

interface Player {
  readonly current: Signal<Track | undefined>;
  play(query: string): Promise<"played" | "superseded">;
}

const AUDIO_OUTPUT = service<AudioOutput>("examples/planet/audio-output");
const MEDIA_SOURCES = extensionPoint<MediaSource>("examples/planet/media-sources");
const PLAYER = service<Player>("examples/planet/player");
const TRACK_CHANGED = event<Track>("examples/planet/track-changed");

export async function planetScenario(): Promise<ExampleResult> {
  const audioUris: string[] = [];
  const history: Track[] = [];
  const shellTracks: string[] = [];
  let playerStarts = 0;
  const playing = Promise.withResolvers<void>();
  const finishPlayback = Promise.withResolvers<void>();

  const audioAdapter = definePlugin({
    name: "examples.planet.adapter.audio",
    provides: { audio: AUDIO_OUTPUT },
    setup: () => ({
      audio: {
        async play(uri: string, signal: CancellationSignal) {
          signal.throwIfAborted();
          audioUris.push(uri);
          if (uri.endsWith("/superseded")) {
            playing.resolve();
            await finishPlayback.promise;
          }
        },
      },
    }),
  });
  const localSource = definePlugin({
    name: "examples.planet.source.local",
    setup(context) {
      const source: MediaSource = {
        id: "local",
        score: () => 10,
        async resolve(query, signal) {
          signal.throwIfAborted();
          return `file:///music/${query}.flac`;
        },
      };
      context.contributions.add(MEDIA_SOURCES, source.id, source);
    },
  });
  const playerPlugin = definePlugin({
    name: "examples.planet.player",
    requires: { audio: AUDIO_OUTPUT, sources: MEDIA_SOURCES },
    provides: { player: PLAYER },
    setup(context) {
      playerStarts++;
      const [current, setCurrent] = signal<Track | undefined>(undefined);
      let playback: ChildLifetime | undefined;

      async function playTrack(query: string, signal: CancellationSignal) {
        signal.throwIfAborted();
        let selected: { entry: ContributionEntry; score: number } | undefined;
        for (const entry of context.dependencies.sources.get()) {
          const score = await context.dependencies.sources.use(entry, (source) =>
            source.score(query),
          );
          if (!selected || score > selected.score) selected = { entry, score };
        }
        if (!selected) throw new Error("No media source is available");
        const track = await context.dependencies.sources.use(selected.entry, async (source) => {
          const uri = await source.resolve(query, signal);
          signal.throwIfAborted();
          await context.dependencies.audio.play(uri, signal);
          return Object.freeze({ query, uri, source: source.id });
        });
        // An external output can finish after the next playback has taken ownership.
        signal.throwIfAborted();
        setCurrent(track);
        await context.events.emit(TRACK_CHANGED, track);
      }

      return {
        player: {
          current,
          async play(query: string) {
            const previous = playback;
            const currentPlayback = context.lifetime.child("playback");
            const { signal } = currentPlayback;
            playback = currentPlayback;
            await previous?.[asyncDisposeSymbol]();
            try {
              await playTrack(query, signal);
              return "played";
            } catch (error) {
              if (playback !== currentPlayback && isCancellationReason(signal, error))
                return "superseded";
              throw error;
            }
          },
        },
      };
    },
  });
  const historyPlugin = definePlugin({
    name: "examples.planet.history",
    setup(context) {
      context.events.on(TRACK_CHANGED, (track) => history.push(track));
    },
  });
  const shellPlugin = definePlugin({
    name: "examples.planet.shell",
    requires: { player: PLAYER },
    setup(context) {
      const synchronize = () => {
        const track = context.dependencies.player.current.get();
        if (track) shellTracks.push(`${track.source}:${track.query}`);
      };
      context.lifetime.use(context.dependencies.player.current.subscribe(synchronize));
    },
  });
  const remoteSource = definePlugin({
    name: "examples.planet.source.remote",
    setup(context) {
      const source: MediaSource = {
        id: "remote",
        score: () => 100,
        async resolve(query, signal) {
          signal.throwIfAborted();
          return `https://media.example/${encodeURIComponent(query)}`;
        },
      };
      context.contributions.add(MEDIA_SOURCES, source.id, source);
    },
  });

  await using host = createHost({ name: "planet-example" });
  const initial = host.change();
  initial.install("audio", { plugin: audioAdapter });
  initial.install("local", { plugin: localSource });
  initial.install("player", { plugin: playerPlugin });
  initial.install("history", { plugin: historyPlugin });
  initial.install("shell", { plugin: shellPlugin });
  await host.apply(await host.plan(initial));
  await host.start();

  const remoteReference = "remote";
  const remoteActivation = "media:remote";
  await using platform = createPlatform({
    id: "media-providers",
    host,
    apiVersion: "1.0.0",
    authorize: allowPermissions(["network"]),
    load: memoryLoader([[remoteReference, remoteSource]]),
  });
  const [remote] = await platform.select([
    platform.catalog.add({
      revision: "remote-content-1",
      manifest: {
        name: remoteSource.name,
        version: "1.0.0",
        activation: [remoteActivation],
        permissions: ["network"],
      },
      reference: remoteReference,
    }),
  ]);

  await host.use(PLAYER, (player) => player.play("intro"));
  await platform.activate(remoteActivation);
  const superseded = host.use(PLAYER, (player) => player.play("superseded"));
  await playing.promise;
  try {
    await host.use(PLAYER, (player) => player.play("album 42"));
  } finally {
    finishPlayback.resolve();
  }
  const supersededPlaybacks = Number((await superseded) === "superseded");
  await platform.activate([], { remove: [remote] });
  await host.use(PLAYER, (player) => player.play("outro"));

  return {
    title: "Planet: media providers, playback ownership and call-time selection",
    facts: [
      `The player picked the best available source each time: ${history.map((track) => track.source).join(" → ")}.`,
      `Audio output received ${audioUris.join(", ")}.`,
      `Providers were added and removed live, yet the player started ${playerStarts} time — an ExtensionPoint is not a dependency edge.`,
      `Replacing playback aborted ${supersededPlaybacks} late playback completion before it could publish a track.`,
      `The shell observed ${shellTracks.join(", ")}; the player kept one playback Lifetime, replaced per track.`,
      "Platform owns its installation identities; disposal removes its downloaded providers through one Core Plan.",
    ],
  };
}
