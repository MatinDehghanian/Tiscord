import { Room, RoomEvent, Track, type Participant, type LocalParticipant, ScreenSharePresets } from "livekit-client";
import { notifyDesktop, playStreamSound } from "./sound";

export interface StreamShareOptions {
  resolution: "720p" | "1080p" | "source";
  fps: 5 | 15 | 30 | 60;
  audio: boolean;
}

function captureScreen({ resolution, fps, audio }: StreamShareOptions = { resolution: "1080p", fps: 30, audio: true }) {
  const [width, height] = resolution === "720p" ? [1280, 720] : resolution === "1080p" ? [1920, 1080] : [2560, 1440];
  return { audio, resolution: { width, height, frameRate: fps } };
}

export function startScreenShare(participant: LocalParticipant, options?: StreamShareOptions) {
  const capture = captureScreen(options);
  // A capture frame rate is only a request to the browser. Cap the sender as well.
  const preset = capture.resolution.width === 1280 ? ScreenSharePresets.h720fps5 : ScreenSharePresets.h1080fps15;
  return participant.setScreenShareEnabled(true, capture, options?.fps === 5
    ? { screenShareEncoding: { ...preset.encoding, maxFramerate: 5 } }
    : undefined);
}

// One selection per room. Bind it to the publication so restarting a share needs a fresh Watch.
export class Streams {
  private selected?: string;
  private known = new Set<string>();
  private ready = false;

  constructor(private room: Room, private refresh: () => void, private deafened: () => boolean) {
    const update = () => this.sync();
    room.on(RoomEvent.TrackPublished, update)
      .on(RoomEvent.TrackUnpublished, update)
      .on(RoomEvent.ParticipantConnected, update)
      .on(RoomEvent.ParticipantDisconnected, update)
      .on(RoomEvent.Reconnected, update)
      .on(RoomEvent.TrackSubscribed, (track, pub, peer) => {
        if (pub.source === Track.Source.ScreenShareAudio) track.mediaStreamTrack.enabled = this.watching(peer);
      })
      .on(RoomEvent.LocalTrackPublished, pub => {
        if (pub.source === Track.Source.ScreenShare && !this.deafened()) playStreamSound();
      });
  }

  // Existing streams on join are listed silently.
  connected() {
    this.sync();
    this.ready = true;
  }

  watching(peer: Participant) {
    return !!this.selected && peer.getTrackPublication(Track.Source.ScreenShare)?.trackSid === this.selected;
  }

  watch(identity: string | null) {
    const peer = identity ? this.room.remoteParticipants.get(identity) : undefined;
    this.selected = peer?.getTrackPublication(Track.Source.ScreenShare)?.trackSid;
    this.sync();
    return !!this.selected;
  }

  private sync() {
    const live = new Set<string>();
    for (const peer of this.room.remoteParticipants.values()) {
      const sid = peer.getTrackPublication(Track.Source.ScreenShare)?.trackSid;
      if (sid) {
        live.add(sid);
        if (this.ready && !this.known.has(sid) && !this.deafened()) {
          playStreamSound();
          notifyDesktop(peer.name || peer.identity, "Started sharing their screen", undefined, "stream");
        }
      }
      for (const pub of peer.trackPublications.values()) {
        const screen = pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio;
        const want = screen ? this.watching(peer) : pub.source === Track.Source.Camera || pub.source === Track.Source.Microphone;
        if (pub.isDesired !== want) pub.setSubscribed(want);
        // Gate audio immediately while subscription signaling is in flight.
        if (pub.source === Track.Source.ScreenShareAudio && pub.track) pub.track.mediaStreamTrack.enabled = want;
      }
    }
    if (this.selected && !live.has(this.selected)) this.selected = undefined;
    this.known = live;
    this.refresh();
  }
}
