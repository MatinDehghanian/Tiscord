import { createLocalAudioTrack, type LocalAudioTrack, TrackEvent } from "livekit-client";
import { callEngine } from "./call";
import { MicProcessor, micCaptureOptions, micSettingsChanged } from "./noise";
import { getSettings, subscribeSettings } from "./settings";
import { voice } from "./voice";

// A separate, never-published input works even with PTT, personal or server mute.
// Do not send the monitor back into the playback mix used as Sonora's reference.
export function startMicTest(onLevel: (peak: number) => void, onError: (message: string) => void) {
  let stopped = false;
  let guard: ReturnType<typeof voice.beginMicTest> | undefined;
  let input: LocalAudioTrack | undefined;
  let output: GainNode | undefined;
  let analyser: AnalyserNode | undefined;
  let unsubscribe: (() => void) | undefined;
  let frame = 0;

  function stop() {
    if (stopped) return;
    stopped = true;
    unsubscribe?.();
    cancelAnimationFrame(frame);
    output?.disconnect();
    analyser?.disconnect();
    input?.stop();
    guard?.stop();
  }

  function fail(error: unknown) {
    if (stopped) return;
    stop();
    onError(error instanceof Error ? error.message : "Microphone unavailable");
  }

  async function start() {
    const playback = voice.getMicPlayback();
    if (!playback) throw new Error("Audio playback unavailable");
    const { context } = playback;
    guard = voice.beginMicTest();
    await Promise.all([guard.ready, callEngine.waitForMicMute()]);
    if (stopped) return;
    const initial = getSettings();
    const track = await createLocalAudioTrack(micCaptureOptions(initial));
    if (stopped) return track.stop();
    input = track;
    track.on(TrackEvent.Ended, () => fail(new Error("Microphone disconnected")));
    await track.setAudioContext(context);
    if (stopped) return;
    const processor = new MicProcessor(initial, playback);
    await track.setProcessor(processor);
    if (stopped) return;
    const meter = analyser = context.createAnalyser();
    meter.fftSize = 1024;
    const volume = output = context.createGain();
    processor.connectMonitor(meter);
    meter.connect(volume);
    function apply(previous: typeof initial) {
      const current = getSettings();
      volume.gain.value = current.outputVolume / 100;
      if (micSettingsChanged(current, previous)) void processor.applySettings(track, current).catch(fail);
    }
    unsubscribe = subscribeSettings(apply);
    apply(initial);
    volume.connect(context.destination);
    const samples = new Float32Array(meter.fftSize);
    let level = 0;
    function tick() {
      meter.getFloatTimeDomainData(samples);
      level *= 0.85;
      for (const sample of samples) level = Math.max(level, Math.abs(sample));
      onLevel(Math.min(1, level));
      frame = requestAnimationFrame(tick);
    }
    tick();
  }

  void start().catch(fail);
  return stop;
}
