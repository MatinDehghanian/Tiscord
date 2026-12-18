"""Measure bidirectional decoded audio in a dedicated LiveKit test room.

Pipe a JSON array of two fresh {url, token} responses on stdin. Requires
livekit and numpy. Use --wait-for-drain only during regional recovery.
"""
import argparse
import asyncio
import gc
import json
import sys

import numpy as np
from livekit import rtc

RATE = 48000
TONES = (600, 1000)


async def publish(source, frequency, stop):
    samples = (np.sin(2 * np.pi * frequency * np.arange(480) / RATE) * 6000).astype(np.int16)
    while not stop.is_set():
        await source.capture_frame(rtc.AudioFrame(samples.tobytes(), RATE, 1, len(samples)))


async def measure(stream, expected):
    # Check consecutive decoded windows to exclude silence, echo and startup noise.
    samples = bytearray()
    passed = 0
    async for event in stream:
        samples.extend(event.frame.data.tobytes())
        if len(samples) < RATE // 5:
            continue
        pcm = np.frombuffer(bytes(samples[:RATE // 5]), dtype=np.int16).astype(float)
        del samples[:RATE // 5]
        peak = int(np.argmax(abs(np.fft.rfft(pcm * np.hanning(len(pcm)))))) * 10
        rms = float(np.sqrt(np.mean(pcm ** 2)))
        passed = passed + 1 if peak == expected and rms > 100 else 0
        if passed == 10:
            print(f"Received {peak} Hz for 1 s, final RMS {rms:.0f}", flush=True)
            return
    raise RuntimeError("Audio ended before verification")


async def probe(credentials, wait):
    rooms = [rtc.Room(), rtc.Room()]
    streams = [asyncio.Queue() for _ in rooms]
    disconnected = [asyncio.Event() for _ in rooms]
    tasks = []
    sources = []
    receivers = []
    stop = asyncio.Event()
    try:
        for i, room in enumerate(rooms):
            @room.on("track_subscribed")
            def subscribed(track, publication, participant, index=i):
                if track.kind == rtc.TrackKind.KIND_AUDIO:
                    streams[index].put_nowait((participant.identity, rtc.AudioStream(track)))

            @room.on("disconnected")
            def closed(*args, index=i):
                disconnected[index].set()

            await room.connect(credentials[i]["url"], credentials[i]["token"])
        if rooms[0].name != rooms[1].name or rooms[0].local_participant.identity == rooms[1].local_participant.identity:
            raise ValueError("Use distinct test accounts in the same room")
        for room, tone in zip(rooms, TONES):
            source = rtc.AudioSource(RATE, 1)
            sources.append(source)
            track = rtc.LocalAudioTrack.create_audio_track("probe", source)
            opts = rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE)
            await room.local_participant.publish_track(track, opts)
            tasks.append(asyncio.create_task(publish(source, tone, stop)))
        async with asyncio.timeout(25):
            pairs = await asyncio.gather(*(q.get() for q in streams))
            receivers = [stream for _, stream in pairs]
            for i, (sender, _) in enumerate(pairs):
                if sender != rooms[1-i].local_participant.identity:
                    raise RuntimeError("Unexpected participant")
            await asyncio.gather(*(measure(stream, TONES[1-i]) for i, (_, stream) in enumerate(pairs)))
        print("PASS duplex", flush=True)
        if wait:
            async with asyncio.timeout(wait):
                await asyncio.gather(*(event.wait() for event in disconnected))
            print("Both participants disconnected", flush=True)
    finally:
        # Let any native capture callback complete before closing the FFI loop.
        stop.set()
        await asyncio.gather(*tasks, return_exceptions=True)
        await asyncio.gather(*(stream.aclose() for stream in receivers))
        await asyncio.gather(*(room.disconnect() for room in rooms))
        for source in sources:
            await source.aclose()


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wait-for-drain", type=int, default=0, metavar="SECONDS")
    args = parser.parse_args()
    try:
        await probe(json.load(sys.stdin), args.wait_for_drain)
    finally:
        # Release cyclic track/room references while native callbacks can still
        # post to a running loop, before Python tears down the LiveKit SDK.
        gc.collect()
        await asyncio.sleep(1)


if __name__ == "__main__":
    asyncio.run(main())
