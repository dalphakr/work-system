#import "meeting_audio.h"
#import <CoreAudio/CATapDescription.h>
#import <CoreAudio/AudioHardwareTapping.h>
#import <stdatomic.h>

// One HAL clock. When present, the mic channels precede the mono tap.
// The ring holds one channel per selected track, including a lone tap.
// The real-time thread only validates and copies to a bounded SPSC ring.
typedef struct {
    UInt32 channels;
    UInt32 inputChannels;
    UInt32 micChannels;
    size_t capacity;
    float *samples;
    _Atomic uint64_t written, consumed;
    _Atomic bool gap;
    bool timed;
    double next;
} WSInput;

static OSStatus receiveAudio(AudioDeviceID device, const AudioTimeStamp *now, const AudioBufferList *input,
                             const AudioTimeStamp *time, AudioBufferList *output,
                             const AudioTimeStamp *outputTime, void *context) {
    (void)device; (void)now; (void)output; (void)outputTime;
    WSInput *ring = context;
    if (atomic_load(&ring->gap)) return noErr;
    uint64_t written = atomic_load(&ring->written);
    UInt32 frames = 0, channels = 0;
    if (!input || !input->mNumberBuffers) goto fail;
    for (UInt32 i = 0; i < input->mNumberBuffers; i++) {
        const AudioBuffer *buffer = &input->mBuffers[i];
        UInt32 count = buffer->mNumberChannels;
        if (!count || count > 64 || !buffer->mData) goto fail;
        if (!i) frames = buffer->mDataByteSize / (sizeof(float) * count);
        if (!frames || buffer->mDataByteSize != sizeof(float) * count * frames) goto fail;
        channels += count;
    }
    if (channels != ring->inputChannels ||
        written - atomic_load(&ring->consumed) + frames > ring->capacity) goto fail;
    if (time && (time->mFlags & kAudioTimeStampSampleTimeValid)) {
        if (ring->timed && fabs(time->mSampleTime - ring->next) > 1) goto fail;
        ring->timed = true;
        ring->next = time->mSampleTime + frames;
    }
    for (UInt32 frame = 0; frame < frames; frame++) {
        float *target = ring->samples + ((written + frame) % ring->capacity) * ring->channels;
        UInt32 channel = 0;
        float mic = 0;
        for (UInt32 i = 0; i < input->mNumberBuffers; i++) {
            const AudioBuffer *buffer = &input->mBuffers[i];
            const float *samples = (const float *)buffer->mData + frame * buffer->mNumberChannels;
            for (UInt32 j = 0; j < buffer->mNumberChannels; j++, channel++) {
                if (channel < ring->micChannels) mic += samples[j];
                else target[ring->channels - 1] = samples[j];
            }
        }
        if (ring->micChannels) target[0] = mic / ring->micChannels;
    }
    atomic_store(&ring->written, written + frames);
    return noErr;
fail:
    atomic_store(&ring->gap, true);
    return noErr;
}

static UInt32 inputChannels(AudioDeviceID device, double *rate) {
    AudioObjectPropertyAddress address = {kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput, 0};
    UInt32 size = 0;
    AudioStreamID streams[64];
    if (AudioObjectGetPropertyDataSize(device, &address, 0, NULL, &size) || !size || size > sizeof(streams) ||
        AudioObjectGetPropertyData(device, &address, 0, NULL, &size, streams)) return 0;
    address = (AudioObjectPropertyAddress){kAudioStreamPropertyVirtualFormat, kAudioObjectPropertyScopeGlobal, 0};
    UInt32 channels = 0;
    for (size_t i = 0; i < size / sizeof(AudioStreamID); i++) {
        AudioStreamBasicDescription format = {0};
        UInt32 length = sizeof(format);
        if (AudioObjectGetPropertyData(streams[i], &address, 0, NULL, &length, &format) ||
            format.mFormatID != kAudioFormatLinearPCM || !(format.mFormatFlags & kAudioFormatFlagIsFloat) ||
            format.mBitsPerChannel != 32 || !format.mChannelsPerFrame ||
            (i && *rate != format.mSampleRate)) return 0;
        *rate = format.mSampleRate;
        channels += format.mChannelsPerFrame;
    }
    return channels;
}

static NSString *const audioAccess = @"No audio from the selected meeting app. Check the call and allow System Audio Recording in System Settings.";
static NSString *const systemAccess = @"No system audio. Check playback and allow System Audio Recording in System Settings.";
static NSString *const micAccess = @"No microphone audio. Check the selected microphone, mute switch and System Settings.";
static NSString *const formatChanged = @"The audio input changed or missed samples. Check the selected sources and resume.";

@implementation WSMeetingAudio {
    WSMeetingSource *_source;
    AudioObjectID _tap, _aggregate;
    AudioDeviceID _device;
    AudioDeviceIOProcID _proc;
    WSInput _ring;
    AVAudioConverter *_converter;
    NSMutableData *_pending[2];
    uint64_t _silent[2];
    BOOL _heard[2];
    NSTimeInterval _lastInput, _lastCheck;
}

- (instancetype)initWithSource:(WSMeetingSource *)source offset:(uint64_t)offset {
    if ((self = [super init])) {
        _source = source;
        _sampleCount = offset;
    }
    return self;
}

- (NSString *)tapError {
    return _source.systemAudio ? systemAccess : audioAccess;
}

- (NSString *)createCallDevice {
    CATapDescription *description;
    if (_source.systemAudio) {
        description = [[CATapDescription alloc] initMonoGlobalTapButExcludeProcesses:@[]];
    } else {
        if (!_source.processes.count) return audioAccess;
        description = [[CATapDescription alloc] initMonoMixdownOfProcesses:_source.processes.allObjects];
    }
    description.name = @"Work System meeting";
    description.privateTap = YES;
    description.exclusive = _source.systemAudio;
    description.muteBehavior = CATapUnmuted;
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 260000
    if (@available(macOS 26, *)) description.processRestoreEnabled = NO;
#endif
    if (!description || AudioHardwareCreateProcessTap(description, &_tap) || !_tap) return self.tapError;
    AudioObjectPropertyAddress address = {kAudioTapPropertyUID, kAudioObjectPropertyScopeGlobal, 0};
    CFStringRef uid = NULL;
    UInt32 size = sizeof(uid);
    if (AudioObjectGetPropertyData(_tap, &address, 0, NULL, &size, &uid) || !uid) return self.tapError;
    NSMutableDictionary *aggregate = [@{
        @kAudioAggregateDeviceNameKey: @"Work System meeting",
        @kAudioAggregateDeviceUIDKey: NSUUID.UUID.UUIDString,
        @kAudioAggregateDeviceIsPrivateKey: @YES,
        @kAudioAggregateDeviceTapAutoStartKey: @NO,
        @kAudioAggregateDeviceTapListKey: @[@{
            @kAudioSubTapUIDKey: CFBridgingRelease(uid),
            @kAudioSubTapDriftCompensationKey: @YES
        }]
    } mutableCopy];
    if (!_source.microphoneOff) {
        aggregate[@kAudioAggregateDeviceMainSubDeviceKey] = _source.uid;
        aggregate[@kAudioAggregateDeviceSubDeviceListKey] = @[@{@kAudioSubDeviceUIDKey: _source.uid}];
    }
    if (AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)aggregate, &_aggregate) || !_aggregate)
        return self.tapError;
    _device = _aggregate;
    return nil;
}

- (BOOL)configure:(UInt32)micChannels rate:(double)rate {
    if ((micChannels == 0) != _source.microphoneOff || micChannels > 64 ||
        !(rate >= 8000 && rate <= 192000)) return NO;
    _ring.micChannels = micChannels;
    _ring.inputChannels = micChannels + _source.hasTap;
    _ring.channels = (micChannels > 0) + _source.hasTap;
    _ring.capacity = (size_t)ceil(rate * 3);
    _ring.samples = calloc(_ring.capacity * _ring.channels, sizeof(float));
    if (!_ring.samples) return NO;
    for (UInt32 i = 0; i < _ring.channels; i++) _pending[i] = [NSMutableData data];
    AVAudioFormat *from = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatFloat32
                              sampleRate:rate channels:_ring.channels interleaved:YES];
    AVAudioFormat *to = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16
                            sampleRate:16000 channels:_ring.channels interleaved:YES];
    _converter = [[AVAudioConverter alloc] initFromFormat:from toFormat:to];
    _converter.sampleRateConverterQuality = AVAudioQualityHigh;
    _lastInput = _lastCheck = NSProcessInfo.processInfo.systemUptime;
    return _converter != nil;
}

- (NSString *)start {
    NSString *error = [_source prepare];
    if (error) return error;
    double rate = 0;
    UInt32 mics = 0;
    if (!_source.microphoneOff) {
        _device = _source.mic;
        mics = inputChannels(_device, &rate);
        if (!mics) return formatChanged;
    }
    if (_source.hasTap) {
        if ((error = [self createCallDevice])) return error;
        // The aggregate's virtual input format defines the callback clock,
        // even when there is no hardware subdevice.
        if (inputChannels(_device, &rate) != mics + 1) return formatChanged;
    }
    if (![self configure:mics rate:rate]) return formatChanged;
    if (AudioDeviceCreateIOProcID(_device, receiveAudio, &_ring, &_proc) || !_proc ||
        AudioDeviceStart(_device, _proc)) return _source.hasTap ? self.tapError : micAccess;
    return nil;
}

- (void)close {
    if (_proc) {
        AudioDeviceStop(_device, _proc);
        AudioDeviceDestroyIOProcID(_device, _proc);
        _proc = NULL;
    }
    if (_aggregate) { AudioHardwareDestroyAggregateDevice(_aggregate); _aggregate = 0; }
    if (_tap) { AudioHardwareDestroyProcessTap(_tap); _tap = 0; }
}

- (void)dealloc {
    [self close];
    free(_ring.samples);
}

- (void)emit:(NSMutableArray *)events frames:(NSUInteger)frames {
    for (UInt32 i = 0; i < _ring.channels; i++) {
        NSData *data = [_pending[i] subdataWithRange:NSMakeRange(0, frames * 2)];
        [events addObject:@{@"type":@"audio", @"track":!i && _ring.micChannels ? @"mic" : @"app",
                            @"startMs":@(_sampleCount / 16), @"pcm":[data base64EncodedStringWithOptions:0]}];
        [_pending[i] replaceBytesInRange:NSMakeRange(0, data.length) withBytes:NULL length:0];
    }
    _sampleCount += frames;
}

- (void)append:(AVAudioPCMBuffer *)buffer events:(NSMutableArray *)events {
    const int16_t *samples = buffer.int16ChannelData[0];
    for (UInt32 i = 0; i < _ring.channels; i++) {
        NSUInteger offset = _pending[i].length;
        [_pending[i] increaseLengthBy:buffer.frameLength * 2];
        int16_t *dest = (int16_t *)((uint8_t *)_pending[i].mutableBytes + offset);
        for (UInt32 n = 0; n < buffer.frameLength; n++) {
            int16_t value = samples[n * _ring.channels + i];
            dest[n] = value;
            if (abs(value) > 2) {
                _heard[i] = YES;
                _silent[i] = 0;
            } else _silent[i]++;
        }
    }
    while (_pending[0].length >= 16000) [self emit:events frames:8000];
}

- (NSArray *)read:(BOOL)finish error:(NSString **)error {
    if (finish) [self close];
    NSMutableArray *events = [NSMutableArray array];
    WSInput *ring = &_ring;
    uint64_t limit = atomic_load(&ring->written);
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    if (limit != atomic_load(&ring->consumed)) _lastInput = now;
    if (!finish && now - _lastCheck >= 0.5) {
        _lastCheck = now;
        double rate = 0;
        if (inputChannels(_device, &rate) != ring->inputChannels ||
            rate != _converter.inputFormat.sampleRate) *error = formatChanged;
        else *error = [_source check];
    }
    if (atomic_load(&ring->gap)) *error = formatChanged;
    if (!finish && now - _lastInput > 3) *error = _source.hasTap ? self.tapError : micAccess;
    if (!finish && limit == atomic_load(&ring->consumed)) return events;
    AVAudioFormat *from = _converter.inputFormat;
    AVAudioPCMBuffer *output = [[AVAudioPCMBuffer alloc] initWithPCMFormat:_converter.outputFormat frameCapacity:8000];
    for (;;) {
        output.frameLength = 0;
        AVAudioConverterOutputStatus status = [_converter convertToBuffer:output error:nil
            withInputFromBlock:^AVAudioBuffer *(AVAudioPacketCount requested, AVAudioConverterInputStatus *state) {
                uint64_t offset = atomic_load(&ring->consumed);
                if (offset == limit) {
                    *state = finish ? AVAudioConverterInputStatus_EndOfStream : AVAudioConverterInputStatus_NoDataNow;
                    return nil;
                }
                size_t pos = offset % ring->capacity;
                UInt32 count = (UInt32)MIN(MIN(limit - offset, requested), ring->capacity - pos);
                AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:from frameCapacity:count];
                buffer.frameLength = count;
                memcpy(buffer.floatChannelData[0], ring->samples + pos * ring->channels,
                       count * ring->channels * sizeof(float));
                atomic_store(&ring->consumed, offset + count);
                *state = AVAudioConverterInputStatus_HaveData;
                return buffer;
            }];
        if (output.frameLength) [self append:output events:events];
        if (status == AVAudioConverterOutputStatus_Error) *error = formatChanged;
        if (status != AVAudioConverterOutputStatus_HaveData || !output.frameLength) break;
    }
    if (finish && _pending[0].length) [self emit:events frames:_pending[0].length / 2];
    // HAL can return digital zero after a system audio denial. Never treat
    // sustained missing input as a successful one-sided call.
    for (UInt32 i = 0; i < ring->channels; i++) {
        if (!*error && (_silent[i] >= 16000 * (_heard[i] ? 60 : 10) ||
                        (finish && !_heard[i] && _silent[i] >= 16000)))
            *error = !i && ring->micChannels ? micAccess : self.tapError;
    }
    return events;
}
@end
