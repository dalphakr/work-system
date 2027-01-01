#import "meeting_audio.h"
#import <AppKit/AppKit.h>
#import <CoreAudio/CATapDescription.h>
#import <libproc.h>

static NSArray<NSNumber *> *objects(AudioObjectPropertySelector selector) {
    AudioObjectPropertyAddress address = {selector, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
    UInt32 size = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &address, 0, NULL, &size) || !size) return @[];
    NSMutableData *storage = [NSMutableData dataWithLength:size];
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, NULL, &size, storage.mutableBytes)) return @[];
    const AudioObjectID *ids = storage.bytes;
    NSMutableArray *result = [NSMutableArray array];
    for (size_t i = 0; i < size / sizeof(*ids); i++) [result addObject:@(ids[i])];
    return result;
}

static UInt32 number(AudioObjectID object, AudioObjectPropertySelector selector, AudioObjectPropertyScope scope) {
    AudioObjectPropertyAddress address = {selector, scope, kAudioObjectPropertyElementMain};
    UInt32 value = 0, size = sizeof(value);
    return AudioObjectGetPropertyData(object, &address, 0, NULL, &size, &value) == noErr ? value : 0;
}

static NSString *text(AudioObjectID object, AudioObjectPropertySelector selector) {
    AudioObjectPropertyAddress address = {selector, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
    CFStringRef value = NULL;
    UInt32 size = sizeof(value);
    if (AudioObjectGetPropertyData(object, &address, 0, NULL, &size, &value)) return nil;
    return CFBridgingRelease(value);
}

static BOOL microphone(AudioDeviceID device) {
    // An aggregate can contain system-wide taps. Never offer one as a microphone.
    AudioObjectPropertyAddress streams = {kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput, 0};
    UInt32 size = 0;
    return device && number(device, kAudioDevicePropertyDeviceIsAlive, kAudioObjectPropertyScopeGlobal) &&
        number(device, kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal) != kAudioDeviceTransportTypeAggregate &&
        !AudioObjectGetPropertyDataSize(device, &streams, 0, NULL, &size) && size >= sizeof(AudioStreamID);
}

static NSString *micKey(AudioDeviceID device) {
    return [NSString stringWithFormat:@"mic-%u", device];
}

static AudioDeviceID defaultInput(void) {
    return number(kAudioObjectSystemObject, kAudioHardwarePropertyDefaultInputDevice, kAudioObjectPropertyScopeGlobal);
}

// Browser processes can play unrelated tabs. Only list dedicated native clients.
// A launch-specific selection cannot follow a relaunch or a reused PID.
static NSString *appKey(NSRunningApplication *app) {
    if (app.terminated || app.activationPolicy != NSApplicationActivationPolicyRegular ||
        !app.bundleURL || !app.launchDate || !app.localizedName.length || app.processIdentifier <= 0 ||
        ![@[@"us.zoom.xos", @"com.microsoft.teams", @"com.microsoft.teams2",
            @"com.cisco.webexmeetingsapp", @"Cisco-Systems.Spark", @"com.cisco.webexteams"]
            containsObject:app.bundleIdentifier ?: @""]) return nil;
    return [NSString stringWithFormat:@"meeting-%d-%.6f", app.processIdentifier, app.launchDate.timeIntervalSince1970];
}

static NSRunningApplication *selectedApp(NSString *key) {
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications)
        if ([appKey(app) isEqual:key]) return app;
    return nil;
}

static BOOL ownedHelper(NSString *bundle, NSString *executable, pid_t root, pid_t pid,
                        pid_t (^parent)(pid_t)) {
    // Require both containment and ancestry. In particular, a shared WebView,
    // a helper with a matching name, or a second instance is not sufficient.
    if (!bundle.length || ![executable hasPrefix:[bundle stringByAppendingString:@"/Contents/"]]) return NO;
    for (int depth = 0; depth < 16 && pid > 1; depth++) {
        pid = parent(pid);
        if (pid == root) return YES;
    }
    return NO;
}

static NSSet<NSNumber *> *meetingProcesses(NSRunningApplication *app) {
    NSMutableSet *result = [NSMutableSet set];
    NSString *bundle = app.bundleURL.URLByResolvingSymlinksInPath.path;
    pid_t root = app.processIdentifier;
    if (!app || root <= 1 || app.terminated) return result;
    for (NSNumber *object in objects(kAudioHardwarePropertyProcessObjectList)) {
        pid_t pid = (pid_t)number(object.unsignedIntValue, kAudioProcessPropertyPID, kAudioObjectPropertyScopeGlobal);
        if (pid <= 1) continue;
        if (pid != root) {
            char path[PROC_PIDPATHINFO_MAXSIZE];
            if (proc_pidpath(pid, path, sizeof(path)) <= 0) continue;
            NSString *executable = [NSString stringWithUTF8String:path].stringByResolvingSymlinksInPath;
            if (!ownedHelper(bundle, executable, root, pid, ^pid_t(pid_t child) {
                struct proc_bsdinfo info = {0};
                int size = proc_pidinfo(child, PROC_PIDTBSDINFO, 0, &info, sizeof(info));
                return size == sizeof(info) ? (pid_t)info.pbi_ppid : 0;
            })) continue;
        }
        [result addObject:object];
    }
    return result;
}

static BOOL supportsSystemAudio(void) {
    if (@available(macOS 14.2, *))
        return [CATapDescription instancesRespondToSelector:@selector(initMonoGlobalTapButExcludeProcesses:)];
    return NO;
}

@implementation WSMeetingSource
- (BOOL)hasTap {
    return _systemAudio || _app != nil;
}

+ (NSDictionary *)devices {
    NSMutableArray *mics = [NSMutableArray array], *apps = [NSMutableArray array];
    AudioDeviceID preferred = defaultInput();
    for (NSNumber *item in objects(kAudioHardwarePropertyDevices)) {
        AudioDeviceID device = item.unsignedIntValue;
        if (!microphone(device)) continue;
        NSString *name = text(device, kAudioObjectPropertyName);
        if (name.length) [mics insertObject:@{@"id":micKey(device), @"name":name}
                                   atIndex:device == preferred ? 0 : mics.count];
    }
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
        NSString *key = appKey(app);
        if (key) [apps addObject:@{@"id":key, @"name":app.localizedName}];
    }
    AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    NSString *permission = status == AVAuthorizationStatusNotDetermined ? @"unknown" :
        status == AVAuthorizationStatusAuthorized ? @"granted" : @"denied";
    // Clients may auto-select a lone app. A global tap is never an app choice.
    return @{@"microphones":mics, @"apps":apps, @"permission":permission,
             @"systemAudio":@(supportsSystemAudio())};
}

+ (instancetype)resolve:(NSDictionary *)options error:(NSString **)error {
    NSString *mic = options[@"microphoneId"], *key = options[@"appId"];
    BOOL call = [options[@"source"] isEqual:@"call"];
    BOOL system = call && [key isEqual:@"system-audio"];
    BOOL off = [mic isEqual:@"off"];
    if ((!call && (![options[@"source"] isEqual:@"room"] || key)) ||
        (call && (![key isKindOfClass:NSString.class] || !key.length))) {
        *error = @"Choose an open meeting app on this Mac.";
        return nil;
    }
    if (system && !supportsSystemAudio()) {
        *error = @"System audio recording is unavailable on this Mac.";
        return nil;
    }
    if ((off && !system) || (mic && (![mic isKindOfClass:NSString.class] || !mic.length))) {
        *error = @"Choose a microphone on this Mac.";
        return nil;
    }
    WSMeetingSource *source = [WSMeetingSource new];
    source->_systemAudio = system;
    source->_microphoneOff = off;
    if (off) return source;
    if (call && !system) {
        NSRunningApplication *app = selectedApp(key);
        if (!app) {
            *error = @"Choose an open meeting app on this Mac.";
            return nil;
        }
        source.app = key;
        if (!meetingProcesses(app).count) {
            *error = @"Join the call and connect computer audio in the selected meeting app.";
            return nil;
        }
    }
    if (!mic || [mic isEqual:@"default"]) source.mic = defaultInput();
    else for (NSNumber *item in objects(kAudioHardwarePropertyDevices)) {
        if ([micKey(item.unsignedIntValue) isEqual:mic]) source.mic = item.unsignedIntValue;
    }
    if (microphone(source.mic)) source.uid = text(source.mic, kAudioDevicePropertyDeviceUID);
    if (!source.uid.length) {
        *error = @"The selected microphone is unavailable. Connect it or choose another microphone.";
        return nil;
    }
    return source;
}

- (NSString *)prepare {
    if (_microphoneOff) return nil;
    // Reconnecting a USB microphone may allocate a new HAL object ID.
    // Resolve only the hardware UID selected when the session started.
    if (!microphone(_mic) || ![text(_mic, kAudioDevicePropertyDeviceUID) isEqual:_uid]) {
        for (NSNumber *item in objects(kAudioHardwarePropertyDevices)) {
            AudioDeviceID device = item.unsignedIntValue;
            if (microphone(device) && [text(device, kAudioDevicePropertyDeviceUID) isEqual:_uid]) {
                _mic = device;
                break;
            }
        }
    }
    if (_app) {
        _processes = meetingProcesses(selectedApp(_app));
        if (!_processes.count) return @"Join the call and connect computer audio in the selected meeting app.";
    }
    return [self check];
}

- (NSString *)check {
    if (_microphoneOff) return nil;
    if ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio] != AVAuthorizationStatusAuthorized)
        return @"Allow microphone access in System Settings.";
    if (!microphone(_mic) || ![text(_mic, kAudioDevicePropertyDeviceUID) isEqual:_uid])
        return @"The selected microphone disconnected. Reconnect it before resuming.";
    if (number(_mic, kAudioDevicePropertyMute, kAudioObjectPropertyScopeInput) ||
        number(kAudioObjectSystemObject, kAudioHardwarePropertyProcessInputMute, kAudioObjectPropertyScopeGlobal))
        return @"The selected microphone is muted. Unmute it before resuming.";
    if (_app) {
        NSRunningApplication *app = selectedApp(_app);
        if (!app) return @"The selected meeting app closed.";
        if (![_processes isEqualToSet:meetingProcesses(app)])
            return @"The meeting app changed its audio connection. Check the call and resume.";
    }
    return nil;
}
@end
