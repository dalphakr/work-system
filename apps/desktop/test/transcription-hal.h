// Import the SDK before redirecting all device, permission and workspace calls.
// The converter still processes real PCM buffers, exclusively from the fixture.
#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#import <Speech/Speech.h>
#import <WebKit/WebKit.h>
#import <assert.h>
#import <libproc.h>

enum { Mic = 11, Process = 21, Tap = 31, Aggregate = 41, MicStream = 51, TapStream = 52 };
enum Failure { None, CreateTap, TapUID, CreateAggregate, Format, CreateProc, StartIO };
static struct {
    AVAuthorizationStatus permission;
    BOOL forbidMic, unsupported, appOpen, appAudio, unplugged, muted;
    unsigned prompts, starts, globalTaps, appTaps;
    BOOL tap, aggregate, withMic, running;
    enum Failure failure;
    double rate;
    AudioDeviceID device;
    AudioDeviceIOProc proc;
    void *context;
} hal;
static NSURL *settingsURL;
static void (^onGrant)(void);

@interface TestCaptureDevice : NSObject
@end
@implementation TestCaptureDevice
+ (AVAuthorizationStatus)authorizationStatusForMediaType:(AVMediaType)type {
    assert(!hal.forbidMic && [type isEqual:AVMediaTypeAudio]);
    return hal.permission;
}
+ (void)requestAccessForMediaType:(AVMediaType)type completionHandler:(void (^)(BOOL))reply {
    assert(!hal.forbidMic && [type isEqual:AVMediaTypeAudio]);
    hal.prompts++;
    hal.permission = onGrant ? AVAuthorizationStatusAuthorized : AVAuthorizationStatusDenied;
    if (onGrant) onGrant();
    reply(hal.permission == AVAuthorizationStatusAuthorized);
}
@end

@interface TestMeetingApp : NSObject
@end
@implementation TestMeetingApp
- (BOOL)isTerminated { return NO; }
- (NSApplicationActivationPolicy)activationPolicy { return NSApplicationActivationPolicyRegular; }
- (NSURL *)bundleURL { return [NSURL fileURLWithPath:@"/Fixture.app"]; }
- (NSDate *)launchDate { return [NSDate dateWithTimeIntervalSince1970:1234]; }
- (NSString *)localizedName { return @"Meeting fixture"; }
- (NSString *)bundleIdentifier { return @"us.zoom.xos"; }
- (pid_t)processIdentifier { return 123; }
@end

@interface TestWorkspace : NSObject
@end
@implementation TestWorkspace
+ (instancetype)sharedWorkspace {
    static TestWorkspace *workspace;
    if (!workspace) workspace = [TestWorkspace new];
    return workspace;
}
- (NSArray *)runningApplications { return hal.appOpen ? @[[TestMeetingApp new]] : @[]; }
- (NSNotificationCenter *)notificationCenter { return nil; }
- (BOOL)openURL:(NSURL *)url {
    settingsURL = url;
    return YES;
}
@end

@interface TestTap : NSObject
@property NSString *name;
@property BOOL privateTap, exclusive, processRestoreEnabled, global;
@property CATapMuteBehavior muteBehavior;
@end
@implementation TestTap
+ (BOOL)instancesRespondToSelector:(SEL)selector {
    if (selector == @selector(initMonoGlobalTapButExcludeProcesses:)) return !hal.unsupported;
    return [super instancesRespondToSelector:selector];
}
- (instancetype)initMonoGlobalTapButExcludeProcesses:(NSArray *)excluded {
    assert(!hal.unsupported && [excluded isEqual:@[]]);
    if ((self = [super init])) _global = YES;
    return self;
}
- (instancetype)initMonoMixdownOfProcesses:(NSArray *)included {
    assert([included isEqual:@[@(Process)]]);
    return [super init];
}
@end

static OSStatus testProperty(AudioObjectID object, const AudioObjectPropertyAddress *address,
                             UInt32 *size, void *output) {
    AudioObjectPropertySelector key = address->mSelector;
    UInt32 value = 0;
    NSString *string = nil;
    if (hal.forbidMic) {
        assert(object == Tap || object == Aggregate || object == TapStream);
        assert(!hal.withMic);
    }
    switch (key) {
        case kAudioHardwarePropertyDevices:
        case kAudioHardwarePropertyDefaultInputDevice: value = Mic; break;
        case kAudioHardwarePropertyProcessObjectList:
            assert(hal.appOpen);
            if (!hal.appAudio) { *size = 0; return noErr; }
            value = Process;
            break;
        case kAudioProcessPropertyPID: assert(object == Process); value = 123; break;
        case kAudioObjectPropertyName: string = @"Fixture"; break;
        case kAudioDevicePropertyDeviceUID: string = @"fixture-mic"; break;
        case kAudioDevicePropertyDeviceIsAlive: value = !hal.unplugged; break;
        case kAudioDevicePropertyTransportType: value = kAudioDeviceTransportTypeBuiltIn; break;
        case kAudioDevicePropertyMute: value = hal.muted; break;
        case kAudioHardwarePropertyProcessInputMute: break;
        case kAudioTapPropertyUID:
            assert(hal.tap && object == Tap);
            if (hal.failure == TapUID) return -1;
            string = @"fixture-tap";
            break;
        case kAudioDevicePropertyStreams: {
            assert(address->mScope == kAudioObjectPropertyScopeInput);
            assert(object == Mic || (object == Aggregate && hal.aggregate));
            UInt32 streams[] = {MicStream, TapStream};
            BOOL mixed = object == Aggregate && hal.withMic;
            *size = mixed ? sizeof(streams) : sizeof(UInt32);
            if (output) memcpy(output, streams + (object == Aggregate && !mixed), *size);
            return noErr;
        }
        case kAudioStreamPropertyVirtualFormat: {
            assert(object == MicStream || object == TapStream);
            assert(*size == sizeof(AudioStreamBasicDescription));
            *(AudioStreamBasicDescription *)output = (AudioStreamBasicDescription){
                .mFormatID = kAudioFormatLinearPCM, .mFormatFlags = kAudioFormatFlagIsFloat,
                .mBitsPerChannel = 32, .mSampleRate = hal.rate,
                .mChannelsPerFrame = object == MicStream || hal.failure == Format ? 2 : 1
            };
            return noErr;
        }
        default: abort();
    }
    if (string) {
        assert(*size == sizeof(CFStringRef));
        *(CFStringRef *)output = CFBridgingRetain(string);
    } else {
        *size = sizeof(value);
        if (output) *(UInt32 *)output = value;
    }
    return noErr;
}

static OSStatus testCreateTap(TestTap *description, AudioObjectID *tap) {
    assert(!hal.tap && description.privateTap && description.muteBehavior == CATapUnmuted);
    assert(description.exclusive == description.global && !description.processRestoreEnabled);
    if (description.global) hal.globalTaps++;
    else hal.appTaps++;
    if (hal.failure == CreateTap) return -1;
    *tap = Tap;
    hal.tap = YES;
    return noErr;
}

static OSStatus testCreateAggregate(CFDictionaryRef dictionary, AudioDeviceID *aggregate) {
    assert(hal.tap && !hal.aggregate);
    NSDictionary *config = (__bridge NSDictionary *)dictionary;
    assert([config[@kAudioAggregateDeviceIsPrivateKey] boolValue]);
    assert(![config[@kAudioAggregateDeviceTapAutoStartKey] boolValue]);
    NSArray *taps = config[@kAudioAggregateDeviceTapListKey];
    assert(taps.count == 1 && [taps[0][@kAudioSubTapUIDKey] isEqual:@"fixture-tap"]);
    NSArray *inputs = config[@kAudioAggregateDeviceSubDeviceListKey];
    NSString *main = config[@kAudioAggregateDeviceMainSubDeviceKey];
    if (hal.forbidMic) assert(!main && !inputs);
    else {
        assert([main isEqual:@"fixture-mic"] && inputs.count == 1);
        assert([inputs[0][@kAudioSubDeviceUIDKey] isEqual:main]);
    }
    if (hal.failure == CreateAggregate) return -1;
    *aggregate = Aggregate;
    hal.withMic = main != nil;
    hal.aggregate = YES;
    return noErr;
}

static OSStatus testCreateProc(AudioDeviceID device, AudioDeviceIOProc proc, void *context,
                               AudioDeviceIOProcID *identifier) {
    assert(!hal.proc && (hal.aggregate ? device == Aggregate : !hal.forbidMic && device == Mic));
    if (hal.failure == CreateProc) return -1;
    hal.device = device;
    hal.context = context;
    *identifier = hal.proc = proc;
    return noErr;
}

static OSStatus testStart(AudioDeviceID device, AudioDeviceIOProcID proc) {
    assert(hal.proc && proc == hal.proc && device == hal.device && !hal.running);
    if (hal.failure == StartIO) return -1;
    hal.starts++;
    hal.running = YES;
    return noErr;
}

static OSStatus testStop(AudioDeviceID device, AudioDeviceIOProcID proc) {
    assert(hal.proc && proc == hal.proc && device == hal.device);
    hal.running = NO;
    return noErr;
}

static OSStatus testDestroyProc(AudioDeviceID device, AudioDeviceIOProcID proc) {
    assert(!hal.running && hal.proc && proc == hal.proc && device == hal.device);
    hal.proc = NULL;
    hal.context = NULL;
    return noErr;
}

static OSStatus testDestroyAggregate(AudioDeviceID device) {
    assert(hal.aggregate && device == Aggregate && !hal.proc);
    hal.aggregate = hal.withMic = NO;
    return noErr;
}

static OSStatus testDestroyTap(AudioObjectID tap) {
    assert(hal.tap && tap == Tap && !hal.aggregate);
    hal.tap = NO;
    return noErr;
}

#define NSWorkspace TestWorkspace
#define AVCaptureDevice TestCaptureDevice
#define CATapDescription TestTap
#define proc_pidpath(...) 0
#define proc_pidinfo(pid, ...) ((void)(pid), 0)
#define AudioObjectGetPropertyDataSize(obj, addr, qs, q, size) testProperty(obj, addr, size, NULL)
#define AudioObjectGetPropertyData(obj, addr, qs, q, size, out) testProperty(obj, addr, size, out)
#define AudioHardwareCreateProcessTap testCreateTap
#define AudioHardwareDestroyProcessTap testDestroyTap
#define AudioHardwareCreateAggregateDevice testCreateAggregate
#define AudioHardwareDestroyAggregateDevice testDestroyAggregate
#define AudioDeviceCreateIOProcID testCreateProc
#define AudioDeviceStart testStart
#define AudioDeviceStop testStop
#define AudioDeviceDestroyIOProcID testDestroyProc
