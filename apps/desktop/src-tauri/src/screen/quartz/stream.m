// Feed RustDesk's IOSurface path from ScreenCaptureKit on modern macOS.
// The receiver owns its blocks. No callback borrows the capture worker.
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreVideo/CoreVideo.h>
#import <CoreMedia/CoreMedia.h>

typedef void (^VideoHandler)(IOSurfaceRef);
typedef void (^AudioHandler)(const float *, size_t);

API_AVAILABLE(macos(12.3))
@interface TiscordScreen : NSObject <SCStreamOutput, SCStreamDelegate>
@property (copy) VideoHandler video;
@property (copy) AudioHandler audio;
@property (strong) SCStream *stream;
@property BOOL closed;
@end

@implementation TiscordScreen
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    self.video(NULL);
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample
        ofType:(SCStreamOutputType)type {
    if (!CMSampleBufferIsValid(sample)) return;
    if (type == SCStreamOutputTypeScreen) {
        NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, false);
        NSNumber *status = attachments.firstObject[SCStreamFrameInfoStatus];
        if (!status || status.integerValue == SCFrameStatusIdle) return;
        if (status.integerValue == SCFrameStatusComplete || status.integerValue == SCFrameStatusStarted) {
            CVPixelBufferRef image = CMSampleBufferGetImageBuffer(sample);
            if (image && CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA)
                self.video(CVPixelBufferGetIOSurface(image));
        } else {
            self.video(NULL);
        }
        return;
    }
    if (@available(macOS 13.0, *)) {
        if (type != SCStreamOutputTypeAudio || !self.audio) return;
        CMAudioFormatDescriptionRef desc = CMSampleBufferGetFormatDescription(sample);
        const AudioStreamBasicDescription *fmt = desc ? CMAudioFormatDescriptionGetStreamBasicDescription(desc) : NULL;
        if (!fmt || fmt->mFormatID != kAudioFormatLinearPCM || !(fmt->mFormatFlags & kAudioFormatFlagIsFloat)
            || fmt->mBitsPerChannel != 32 || fmt->mChannelsPerFrame != 1 || fmt->mSampleRate != 48000) {
            self.video(NULL);
            return;
        }
        AudioBufferList buffers = {0};
        CMBlockBufferRef retained = NULL;
        OSStatus result = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sample, NULL, &buffers, sizeof(buffers), NULL, NULL,
            kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment, &retained);
        if (!result && buffers.mNumberBuffers == 1 && buffers.mBuffers[0].mData) {
            self.audio(buffers.mBuffers[0].mData, buffers.mBuffers[0].mDataByteSize / sizeof(float));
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
                if (!target) return;
                SCDisplay *selected = nil;
                for (SCDisplay *item in content.displays) {
                    if (item.displayID == display) { selected = item; break; }
                }
                if (!selected || error) { target.video(NULL); return; }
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
                    target.video(NULL);
                    return;
                }
                if (@available(macOS 13.0, *)) {
                    if (target.audio && ![stream addStreamOutput:target type:SCStreamOutputTypeAudio sampleHandlerQueue:queue error:nil]) {
                        target.video(NULL);
                        return;
                    }
                }
                @synchronized (target) {
                    if (target.closed) return;
                    target.stream = stream;
                    [stream startCaptureWithCompletionHandler:^(NSError *err) {
                        if (err) target.video(NULL);
                        else if (target.closed) [stream stopCaptureWithCompletionHandler:nil];
                    }];
                }
            }];
            return (__bridge_retained void *)receiver;
        }
        return NULL;
    }
}

void tiscord_screen_close(void *handle) {
    @autoreleasepool {
        if (@available(macOS 12.3, *)) {
            TiscordScreen *receiver = (__bridge_transfer TiscordScreen *)handle;
            @synchronized (receiver) {
                receiver.closed = YES;
                [receiver.stream stopCaptureWithCompletionHandler:nil];
                receiver.stream = nil;
            }
        }
    }
}
