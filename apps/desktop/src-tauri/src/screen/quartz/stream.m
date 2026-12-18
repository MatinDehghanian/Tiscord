// Feed RustDesk's IOSurface path from ScreenCaptureKit on modern macOS.
// The receiver owns its blocks. No callback borrows the capture worker.
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreVideo/CoreVideo.h>
#import <CoreMedia/CoreMedia.h>
#include <stdlib.h>

typedef void (^VideoHandler)(IOSurfaceRef);
typedef void (^AudioHandler)(const float *, size_t);

API_AVAILABLE(macos(12.3))
@interface TiscordScreen : NSObject <SCStreamOutput, SCStreamDelegate>
@property (copy) VideoHandler video;
@property (copy) AudioHandler audio;
@property (strong) SCStream *stream;
@property (atomic) BOOL closed;
@end

@implementation TiscordScreen
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    if (self.closed) return;
    self.video(NULL);
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample
        ofType:(SCStreamOutputType)type {
    if (self.closed || !CMSampleBufferIsValid(sample)) return;
    if (type == SCStreamOutputTypeScreen) {
        NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, false);
        NSNumber *status = attachments.firstObject[SCStreamFrameInfoStatus];
        if (!status) return;
        NSInteger code = status.integerValue;
        if (code == SCFrameStatusStopped) {
            self.video(NULL);
            return;
        }
        if (code == SCFrameStatusComplete || code == SCFrameStatusStarted) {
            CVPixelBufferRef image = CMSampleBufferGetImageBuffer(sample);
            if (image && CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA) {
                IOSurfaceRef surface = CVPixelBufferGetIOSurface(image);
                if (surface) self.video(surface);
            }
        }
        return;
    }
    if (@available(macOS 13.0, *)) {
        if (type != SCStreamOutputTypeAudio || !self.audio) return;
        if (CMSampleBufferGetNumSamples(sample) == 0) return;
        CMAudioFormatDescriptionRef desc = CMSampleBufferGetFormatDescription(sample);
        const AudioStreamBasicDescription *fmt = desc ? CMAudioFormatDescriptionGetStreamBasicDescription(desc) : NULL;
        if (!fmt || fmt->mFormatID != kAudioFormatLinearPCM
            || !(fmt->mFormatFlags & kAudioFormatFlagIsFloat)
            || (fmt->mFormatFlags & kAudioFormatFlagIsBigEndian)
            || fmt->mBitsPerChannel != 32
            || (fmt->mChannelsPerFrame != 1 && fmt->mChannelsPerFrame != 2)
            || fmt->mSampleRate != 48000) {
            // Drop unexpected audio buffers without killing the video stream.
            return;
        }
        union {
            AudioBufferList list;
            uint8_t raw[sizeof(AudioBufferList) + sizeof(AudioBuffer)];
        } storage = {0};
        AudioBufferList *buffers = &storage.list;
        CMBlockBufferRef retained = NULL;
        OSStatus result = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sample, NULL, buffers, sizeof(storage), NULL, NULL,
            kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment, &retained);
        if (!result) {
            if (fmt->mChannelsPerFrame == 1 && buffers->mNumberBuffers == 1 && buffers->mBuffers[0].mData) {
                self.audio(buffers->mBuffers[0].mData, buffers->mBuffers[0].mDataByteSize / sizeof(float));
            } else if (fmt->mChannelsPerFrame == 2) {
                if (buffers->mNumberBuffers == 2 && buffers->mBuffers[0].mData && buffers->mBuffers[1].mData) {
                    size_t n0 = buffers->mBuffers[0].mDataByteSize / sizeof(float);
                    size_t n1 = buffers->mBuffers[1].mDataByteSize / sizeof(float);
                    size_t count = n0 < n1 ? n0 : n1;
                    if (count > 0 && count <= 24000) {
                        const float *left = (const float *)buffers->mBuffers[0].mData;
                        const float *right = (const float *)buffers->mBuffers[1].mData;
                        float *mono = (float *)malloc(count * sizeof(float));
                        if (mono) {
                            for (size_t i = 0; i < count; i++) mono[i] = 0.5f * (left[i] + right[i]);
                            self.audio(mono, count);
                            free(mono);
                        }
                    }
                } else if (buffers->mNumberBuffers == 1 && buffers->mBuffers[0].mData) {
                    size_t frames = buffers->mBuffers[0].mDataByteSize / (2 * sizeof(float));
                    if (frames > 0 && frames <= 24000) {
                        const float *src = (const float *)buffers->mBuffers[0].mData;
                        float *mono = (float *)malloc(frames * sizeof(float));
                        if (mono) {
                            for (size_t i = 0; i < frames; i++) mono[i] = 0.5f * (src[i * 2] + src[i * 2 + 1]);
                            self.audio(mono, frames);
                            free(mono);
                        }
                    }
                }
            }
        }
        if (retained) CFRelease(retained);
    }
}
@end

int tiscord_screen_version(void) {
    if (@available(macOS 13.0, *)) return 2;
    if (@available(macOS 12.3, *)) return 1;
    return 0;
}

void *tiscord_screen_open(uint32_t display, uint16_t width, uint16_t height, uint8_t fps,
                          VideoHandler video, AudioHandler audio) {
    @autoreleasepool {
        if (@available(macOS 12.3, *)) {
            TiscordScreen *receiver = [TiscordScreen new];
            receiver.video = video;
            receiver.audio = audio;
            __weak TiscordScreen *weakReceiver = receiver;
            [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
                completionHandler:^(SCShareableContent *content, NSError *error) {
                TiscordScreen *target = weakReceiver;
                if (!target || target.closed) return;
                SCDisplay *selected = nil;
                for (SCDisplay *item in content.displays) {
                    if (item.displayID == display) { selected = item; break; }
                }
                if (!selected || error) {
                    if (!target.closed) target.video(NULL);
                    return;
                }
                SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:selected excludingWindows:@[]];
                SCStreamConfiguration *config = [SCStreamConfiguration new];
                config.width = width;
                config.height = height;
                config.pixelFormat = kCVPixelFormatType_32BGRA;
                config.minimumFrameInterval = CMTimeMake(1, fps);
                config.showsCursor = YES;
                config.queueDepth = 3;
                if (@available(macOS 13.0, *)) {
                    config.capturesAudio = target.audio != nil;
                    config.excludesCurrentProcessAudio = YES;
                    config.sampleRate = 48000;
                    config.channelCount = 1;
                }
                SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:target];
                dispatch_queue_t queue = dispatch_queue_create("dev.tiscord.scrap", DISPATCH_QUEUE_SERIAL);
                if (![stream addStreamOutput:target type:SCStreamOutputTypeScreen sampleHandlerQueue:queue error:nil]) {
                    if (!target.closed) target.video(NULL);
                    return;
                }
                if (@available(macOS 13.0, *)) {
                    if (target.audio && ![stream addStreamOutput:target type:SCStreamOutputTypeAudio sampleHandlerQueue:queue error:nil]) {
                        if (!target.closed) target.video(NULL);
                        return;
                    }
                }
                @synchronized (target) {
                    if (target.closed) return;
                    target.stream = stream;
                    [stream startCaptureWithCompletionHandler:^(NSError *err) {
                        if (err) {
                            if (!target.closed) target.video(NULL);
                        } else if (target.closed) {
                            [stream removeStreamOutput:target type:SCStreamOutputTypeScreen error:nil];
                            if (@available(macOS 13.0, *)) {
                                if (target.audio) {
                                    [stream removeStreamOutput:target type:SCStreamOutputTypeAudio error:nil];
                                }
                            }
                            [stream stopCaptureWithCompletionHandler:^(NSError *stopErr) {
                                (void)stopErr;
                                (void)stream;
                            }];
                        }
                    }];
                }
            }];
            return (__bridge_retained void *)receiver;
        }
        return NULL;
    }
}

void tiscord_screen_close(void *handle) {
    if (!handle) return;
    @autoreleasepool {
        if (@available(macOS 12.3, *)) {
            TiscordScreen *receiver = (__bridge_transfer TiscordScreen *)handle;
            SCStream *stream = nil;
            BOOL hasAudio = NO;
            @synchronized (receiver) {
                receiver.closed = YES;
                stream = receiver.stream;
                receiver.stream = nil;
                hasAudio = receiver.audio != nil;
            }
            if (stream) {
                [stream removeStreamOutput:receiver type:SCStreamOutputTypeScreen error:nil];
                if (@available(macOS 13.0, *)) {
                    if (hasAudio) {
                        [stream removeStreamOutput:receiver type:SCStreamOutputTypeAudio error:nil];
                    }
                }
                [stream stopCaptureWithCompletionHandler:^(NSError *err) {
                    (void)err;
                    (void)stream;
                }];
            }
        }
    }
}
